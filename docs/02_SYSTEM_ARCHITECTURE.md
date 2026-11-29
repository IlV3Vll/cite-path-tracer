# System Architecture

## 1. 아키텍처 개요

시스템은 크게 두 영역으로 나뉩니다.

1. **Local Layer**: 브라우저에서 사용자가 열람하는 논문을 파싱·저장하고, Local Reading Trail을 대상으로 검색합니다.
2. **Generation Server**: 프론트엔드가 정제한 chunk와 질문을 받아 답변을 생성하고 대화 이력을 보관합니다. 서버 측 메타데이터 fallback은 MVP에서 제외합니다(04 §10, 결정 D-1).

로컬 우선 접근은 원문 전체를 중앙 서버에 수집하는 의존도를 줄이기 위한 설계 방향입니다.

다만 실제 네트워크 요청에서 어떤 데이터가 서버로 전송되는지는 별도로 명시해야 합니다.

## 2. 주요 구성 요소

### 2.1 Browser Extension UI

책임:

- 현재 탭 및 논문 페이지 식별
- 논문 읽기 UI와 보조 패널 제공
- 인용 정보 및 참고문헌 상호작용
- 사용자 질문 입력
- 검색 근거 및 답변 표시

UI는 파싱·검색·생성의 세부 구현을 직접 소유하지 않고 적절한 서비스 계층에 위임합니다.

### 2.2 Paper Parser

책임:

- 지원되는 웹 페이지에서 논문 구조 추출
- 메타데이터, 섹션, 문단 파싱
- 인용 표기와 참고문헌 연결
- 파싱 결과를 공통 데이터 모델로 변환

권장 개념 모델:

```ts
interface PaperSection {
  sectionId: string;
  heading: string;
  level: number;
  paragraphs: PaperParagraph[];
}

interface PaperParagraph {
  text: string;
  referenceIds: string[];
}

interface PaperChunk {
  chunkId: string;
  paperId: string;
  sectionId: string;
  text: string;
  referenceIds: string[];
  embedding?: number[];
}
```

위 코드는 설계 예시입니다. 실제 코드의 타입 및 필드와 다를 수 있으므로 구현 시 기존 모델을 확인합니다.

파싱 시 원문의 인용 식별자와 참고문헌 식별자 사이의 매핑을 보존합니다.

`referenceOrder`처럼 본문에서 처음 등장한 순서를 별도로 기록하는 것도 고려합니다.

### 2.3 Local Paper Cache

브라우저 IndexedDB(DB `scholar_global_cache` v5, `idb` 사용)에 논문 데이터를 보존합니다. 스토어는 `papers`(파싱 결과, chunk, 인용 위치, 식별자 인덱스), `refLinks`(참고문헌 링크 해소 결과), `embeddings`(chunk 임베딩), `trails`(Trail 레코드)다.

저장 데이터(구현 기준, 05 §3.2):

- Paper metadata: `title`만 저장합니다. authors·date는 저장하지 않습니다.
- Paper sections / paragraphs, Citation items, References, Chunks
- Embeddings: 영속화합니다(384차원 float32). 저장 키에 모델·dtype·접두어·모델 리비전·캐시 형식·batch 크기·chunk 본문 지문이 들어가고, 하나라도 다르면 다시 계산합니다. 용량 상한은 없습니다(05 KI-40).
- Parser version(현재 4), 마지막 방문 시각(`lastVisitedAt`)
- 만료: 마지막 방문 뒤 30일(임시 값)이 지난 논문과 그 임베딩을 사이드패널 시작 5초 뒤 한 번 지웁니다. 현재 Trail과 읽는 중인 논문, `refLinks`는 제외합니다.

캐시와 Trail 관계는 구분합니다.

캐시는 문서 데이터를 저장하고, Trail은 사용자의 탐색 및 문헌 간 관계를 나타냅니다.

### 2.4 Local Reading Trail Service

책임:

- 방문한 논문 식별 및 기록
- Trail에 포함된 논문 집합 관리
- 탐색 순서와 문헌 간 관계 보존
- 특정 Trail의 검색 대상 논문 목록 제공

저장: Trail 하나(확정된 노드와 그 대화)가 IndexedDB `trails` 스토어의 레코드 하납니다. 레코드 id는 서버 대화 키(conversationId)와 같고(D-5), 마지막으로 갱신된 레코드가 지금 Trail입니다. Trail 구조는 서버로 보내지 않습니다(D-3). 논문 본문은 `papers` 스토어(캐시)에 있고 Trail은 논문 ID만 참조합니다. 구현은 `extension/src/lib/chat/trailStore.ts`이며 헤더의 Trail 메뉴(`TrailMenu.svelte`)가 이전 Trail 8개를 보여 주고, 선택한 Trail로 옮깁니다(`chatStore.switchToTrail`). 질문이 있는 Trail에서도 옮길 수 있고 지금 Trail은 이력에 남습니다. 메뉴의 설정에서 Trail의 마지막 갱신 시각 기준으로 기간별(전체·1시간·24시간·7일) 수동 삭제를 합니다(`chatStore.clearTrails`). 자동 삭제는 아직 없습니다(05 KI-41).

데이터 모델은 최소한 다음 관계를 구분해야 합니다.

- `VISITED`: 사용자가 해당 논문을 방문함
- `CITES`: 한 논문이 다른 논문을 인용함
- `NAVIGATED_TO`: 사용자가 한 논문에서 다른 논문으로 이동함

서지학적 인용 관계와 사용자의 실제 탐색 행위를 같은 간선으로 취급하지 않습니다.

현재 구현은 위 세 관계를 간선으로 저장하지 않습니다. Trail 레코드에는 확정된 논문 노드 목록만 있고, 인용 관계는 논문 캐시의 `references`·`citations`에 있으며, 탐색 이동 경로(`referredFrom`)는 구현하지 않았습니다(05 §3.5). 노드는 두 상태입니다. 논문을 열면 잠정(tentative)이고, 그 논문에서 첫 질문을 보내면 확정(confirmed)되며, 저장하는 것은 확정 노드뿐입니다. 검색 범위는 확정 노드와 지금 읽는 논문입니다.

### 2.5 Chunking and Embedding

청킹은 문서 구조를 최대한 보존합니다.

검토할 전략:

- 섹션·문단 기반 구조 인식 청킹
- 문단 길이가 너무 긴 경우의 추가 분할
- 인접 문단 문맥을 위한 overlap
- 청크에 paperId, sectionId, referenceIds 등 메타데이터 연결

Embedding은 Dense Retrieval에 사용합니다.

현재 구현: `multilingual-e5-small`(q8 양자화, ONNX)을 브라우저 안에서 WASM으로 실행합니다(결정 D-9, D-10, D-12). 모델 로드와 추론은 Web Worker에서 하고(Worker를 쓸 수 없으면 메인 스레드로 대체), 논문을 열 때 chunk를 미리 임베딩합니다(passage batch 1). 임베딩은 서버로 보내지 않습니다(D-3). 벡터는 IndexedDB `embeddings`에 영속화합니다(§2.3). 이 모델의 순위는 batch 구성, 런타임(Node 대 브라우저 WASM), chunk 한 글자 편집에 민감합니다(05 KI-27). q8 양자화가 그 원인인지는 검증하지 않았습니다.

### 2.6 Retrieval Layer

Retriever는 검색 전략을 교체할 수 있도록 독립된 구성 요소로 둡니다.

책임:

- 질의와 Trail 문헌을 입력받습니다.
- 검색 후보를 반환합니다.
- 각 결과에 문헌·섹션·문단 및 인용 연결 메타데이터를 보존합니다.
- 검색 점수와 사용한 전략을 기록할 수 있습니다.

검토 가능한 구성:

- BM25 Retriever
- Dense Retriever
- Hybrid Retriever
- RRF 등 후보 결합
- Decision Model 또는 별도 Reranker

초기 기준선은 단순한 BM25 또는 passthrough 구현 등으로 시작할 수 있습니다. 구체적 선택은 실험 설계와 현재 데이터 규모를 고려해 결정합니다.

현재 제품 경로(`extension/src/lib/retrieval/localSearch.ts`)는 Dense 검색기 하나이며 질의마다 상위 5개를 반환합니다(검색 계획이 있으면 질의별 k를 따르고 병합합니다, §3.2). 50자 미만 chunk는 검색에서 제외합니다(D-20). BM25, Hybrid(RRF), `RerankingRetriever`는 인터페이스와 실험용 구현으로 있고 제품 경로에는 연결하지 않았습니다. 재정렬 모델 구현은 없습니다(05 §3.3).

검색 전략의 주요 한계:

- BM25 + Reranker는 BM25가 후보로 가져오지 못한 근거를 복구할 수 없습니다.
- Dense Retrieval은 어휘가 다르게 표현된 의미상 관련 문단을 찾는 데 도움을 줄 수 있습니다.
- Hybrid Retrieval은 후보 검색을 보완할 가능성이 있지만 복잡도와 지연시간이 증가합니다.
- Reranker는 후보 품질에 의존합니다.

### 2.7 Context Builder

Retriever 결과를 생성 모델이 소비할 수 있는 근거 컨텍스트로 구성합니다.

각 근거는 가능하면 다음 정보를 포함합니다.

- 원문 텍스트
- paperId / title
- section heading
- chunkId
- 연결된 referenceIds
- 검색 점수 또는 순위
- 현재 질문과의 관련성 정보

인용 설명을 위한 컨텍스트는 다음 세 종류를 구분합니다.

1. 현재 논문의 citation context
2. 인용 대상 논문의 초록 또는 본문 근거
3. Local Reading Trail의 관련 문헌 근거

### 2.8 Generation Layer

Generator는 Context Builder가 구성한 근거와 질문을 입력받아 답변합니다.

권장 출력 원칙:

- 근거에 없는 사실을 단정하지 않습니다.
- 직접 인용 문맥과 모델의 해석을 구분합니다.
- 서로 다른 문헌의 주장을 혼합하지 않습니다.
- 근거가 부족하면 부족하다고 알립니다.
- 가능하면 원문 위치로 이동할 수 있는 식별자를 반환합니다.

### 2.9 Generation Server

책임 (결정 D-3, D-4, D-5, D-13, D-14, D-15):

- 질문과 근거 chunk를 받아 SSE로 답변을 스트리밍합니다. 서버는 논문, 참고문헌, 초록을 직접 조회하지 않습니다(D-1). 받은 근거만으로 답변을 생성합니다.
- 근거를 모으기 전에 질문과 이전 대화로 검색 계획(검색 필요 여부, 검색어 목록)을 만들어 돌려줍니다(`/v1/plan`, D-22). 서버는 검색하지 않습니다. 검색은 클라이언트가 로컬에서 계획대로 합니다. 근거가 필요 없는 질문(일반 개념 등)은 같은 스트림에서 근거 없이 바로 답합니다(D-25).
- 서버가 발급하는 익명 Bearer 토큰으로 사용자를 구분하고, 대화는 (사용자, conversation)으로 키잉합니다. conversationId는 Trail과 1:1입니다.
- 대화 이력(질문과 답변)을 서버에 보관하고 LLM 호출에 포함합니다. 근거 chunk는 저장하지 않고 로그에도 남기지 않습니다(D-14). 보존 기간과 삭제 정책은 미정입니다. 이력 길이는 글자 예산으로 제한합니다(D-17, 임시 값).
- 임베딩, 논문 전체 본문, Trail 구조는 전송하지 않습니다.

제외된 설계: 초기에 검토한 서버 측 fallback(Kùzu 인용 그래프, DuckDB/AMiner 메타데이터, 제목·초록 임베딩)은 MVP에서 제외합니다(결정 D-1). 기존 backend 구현은 폐기하고(결정 D-2) 새 서버를 `server/`에 만듭니다(결정 D-15).

호스팅 방식, LLM 제공자의 비용·한도, 보존 정책은 미결정입니다(모델은 D-16). 질문, 근거 문단, 답변이 서버로 전송되고 LLM 제공자로 전달될 수 있음을 사용자에게 고지해야 합니다. 확장은 환영 메시지 끝의 ? 아이콘에 마우스를 올리면 안내문이 보이게 합니다.

#### API 계약 v1 (구현: `server/`)

`POST /v1/session` — 본문 없음. 응답 `{"token": "<불투명 문자열>"}`. 이후 모든 요청에 `Authorization: Bearer <token>`을 보냅니다. 토큰을 모르거나 잃으면 새로 발급받고 이전 대화는 접근할 수 없습니다.

`POST /v1/chat` — 요청 본문:

```json
{
  "conversationId": "<UUID, Trail과 1:1>",
  "question": "문자열",
  "evidence": [
    {
      "evidenceId": "T1E1",
      "paperId": "1706.03762",
      "chunkId": "S2_p3",
      "sectionHeading": "Model Architecture",
      "text": "정제된 chunk 본문",
      "referenceIds": ["bib.bib3"]
    }
  ],
  "references": [
    {"paperId": "1706.03762", "refKey": "bib.bib3", "label": "[3]", "title": "문헌 제목", "authors": ["A. Author"], "year": "2016"}
  ]
}
```

- `evidenceId`는 불투명 문자열이며 한 conversation 안에서 유일해야 합니다. 클라이언트는 `T{질문 순번}E{번호}`를 씁니다. 서버는 답변에 이 ID를 그대로 인용하고, 이후 턴에는 이전 근거의 본문이 없습니다.
- `references`는 `evidence[*].referenceIds`가 가리키는 항목만 담습니다. refKey는 논문 안에서만 유일하므로 `paperId`와 함께 식별합니다. 제목을 모르는 항목은 `title`을 null로 보냅니다.
- 근거가 0건이면 서버는 422로 거절합니다(근거 없는 생성 금지). 스키마에 없는 필드, 중복 evidenceId, 근거가 인용하지 않은 참고문헌도 422다. 한도: 근거 10건, 근거당 본문 8,000자, 질문 2,000자, 참고문헌 100건(임시 값이며 튜닝하지 않았습니다).
- 응답은 `text/event-stream`입니다. `data: {"chunk": "..."}`를 여러 번, 마지막에 `data: {"done": true}`를 보냅니다. 오류는 `data: {"error": "..."}` 뒤 종료합니다.
- 서버는 근거 본문과 참고문헌 메타데이터를 저장하지 않고 로그에 남기지 않습니다(D-14). 저장하는 것은 (토큰, conversationId)별 질문·답변 쌍입니다.
- 브라우저 확장에서 호출하려면 서버가 CORS를 허용해야 합니다(환경변수로 허용 출처 지정). 이 경우 manifest `host_permissions`는 바꾸지 않습니다.

`POST /v1/plan` (D-22–D-26) — 검색 계획. 요청 본문은 `{"conversationId": "<UUID>", "question": "문자열"}`뿐입니다(스키마 밖 필드는 422). 근거, 참고문헌, 논문 정보는 보내지 않습니다. 응답은 `/v1/chat`과 같은 SSE이며 이벤트는 다음 순서입니다.

```json
data: {"plan": {"action": "retrieve", "queries": [{"id": "q1", "text": "이전 대화를 풀어 쓴 독립된 검색어", "scope": "local", "k": 5}], "reason": "디버깅용 한 문장"}}
data: {"done": true}
```

- `action: "retrieve"`: `plan` 뒤에 `done`만 옵니다. **대화 이력에는 아무것도 기록하지 않습니다**(클라이언트가 근거를 붙여 `/v1/chat`을 호출할 때 질문이 한 번만 기록됩니다). 클라이언트는 `queries`를 각각 로컬 검색해 순위 교대로 합치고, `chunkId`(논문 간에는 paperId와 함께)로 중복을 제거하고, 근거 10건 상한에서 멈춘 뒤 `/v1/chat`으로 보냅니다. 근거 전송 범위(D-13)는 그대로입니다.
- `action: "no_retrieval"`: 일반 개념 질문, 이전 답변의 번역·요약, 인사, 논문과 무관한 질문. `queries`는 빈 배열이고, 같은 스트림에서 `chunk` 이벤트로 근거 없는 직접 답변이 이어지며 마지막에 `done`이 옵니다. 이 경우에만 질문과 답변을 이력에 기록합니다. 직접 답변은 논문에서 확인한 내용이 아님을 밝히고 `[근거ID]`를 인용하지 않습니다.
- 계획 실패(제한 시간 초과, 계획기 오류, 해석 불가 출력)는 `data: {"error": "..."}` 뒤 종료합니다. 클라이언트는 실패를 사용자에게 보이지 않고 기존 방식(질문 그대로 로컬 Dense top-5)으로 진행합니다.
- `queries`: 1–4개, 각 500자 이하, 같은 문장은 한 번. `scope`는 `local`(특정 내용) 또는 `global`(논문 전체의 요지·기여). `k`는 LLM이 아니라 서버가 질의 개수로 정합니다(1개 5, 2개 5, 3개 3, 4개 2. 총합이 근거 상한 10건 이하. 값은 튜닝하지 않은 임시 값입니다).
- `scope: "global"`인 질의에는 클라이언트가 이미 저장한 초록 chunk(섹션 제목이 Abstract인 것, 현재 읽는 논문 우선, 최대 3건)를 검색 결과 앞에 붙입니다. 별도 전송 필드는 없고 근거 chunk의 승인된 필드로 `/v1/chat`에 실립니다.
- 계획기는 답변 생성기와 시그니처가 분리되어 있고(`Planner.plan`, `Generator.stream`) 지금은 같은 모델(D-16)을 씁니다. 이전 대화는 질의를 풀어 쓰는 데만 쓰며 이전 답변은 앞 300자만 넣습니다.
- 제한 시간(서버 `PLAN_TIMEOUT_SECONDS` 8초, 클라이언트 10초)은 임시 값입니다(처음에는 3.5초·4초였고 실제 사용에서 계획이 대체되어 완화했습니다). 클라이언트 값은 서버 값보다 1.5초 이상 길게 둡니다. 서버 경유 지연은 측정하지 않았습니다.
- 로그에는 질문, 검색어 본문, 이전 대화를 남기지 않고 개수·길이·action·scope만 남깁니다(D-23).

답변 정책(프롬프트): 근거에 직접 나온 내용과 모델의 해석을 구분하고, 근거에 없는 사실은 단정하지 않으며, 인용한 근거는 `[evidenceId]`로 표시합니다. 참고문헌은 서지정보(제목, 저자, 연도)만 근거이며, 그 문헌의 내용은 모델의 배경지식으로 구분해 표시합니다. 근거가 부족하면 부족하다고 답합니다.

## 3. 데이터 흐름

### 3.1 논문 수집 및 캐싱

```text
Browser Tab
    |
    v
Paper Identification
    |
    v
Source-specific Parser
    |
    v
Normalized Paper Model
    |
    +--> Sections / Paragraphs
    |
    +--> Citation Contexts / References
    |
    v
Chunking
    |
    +--> Embedding (if enabled)
    |
    v
Local Paper Cache
    |
    v
Local Reading Trail
```

### 3.2 질문 응답

```text
User Question
    |
    v
Query Plan (POST /v1/plan: 질문만 전송. 실패하면 질문 그대로 검색)
    |
    +--> no_retrieval: 근거 없이 같은 스트림으로 직접 답변 (종료)
    |
    v  retrieve: 검색어 목록
Query Context / Current Paper
    |
    v
Select Trail Papers
    |
    v
Retriever (검색어마다 로컬 검색 → 순위 교대 병합, 근거 10건 상한)
    |
    v
Retrieved Chunks
    |
    v
Context Builder
    |
    +--> Current Citation Context
    +--> Local Trail Evidence
    |
    v
Generator
    |
    v
Answer + Evidence References
```

## 4. 데이터 전송 및 개인정보·저작권 경계

설계 문서와 실제 구현에서 다음을 명확히 구분합니다.

| 데이터 | 기본 처리 방향 | 결정이 필요한 사항 |
|---|---|---|
| 원문 HTML / 본문 | 브라우저에서 파싱 | 원문 HTML은 저장하지 않고 파싱 결과(chunk 등)를 저장합니다. 보존 기간은 논문 캐시 TTL 30일(임시 값, 05 §3.2) |
| 파싱된 문단 | 로컬 IndexedDB에 저장 | 검색으로 고른 chunk만 생성 API로 전송(D-13). 논문 전체는 보내지 않습니다 |
| 임베딩 | 브라우저에서 생성(D-10), 로컬 IndexedDB에 저장 | 서버로 보내지 않습니다(D-3). 저장 용량 상한은 정하지 않았습니다(05 KI-40) |
| 검색된 청크 | 생성 API로 전달(결정 D-3, D-13) | 필드 범위는 §2.9 API 계약. 서버는 저장하지 않고 로그에 남기지 않습니다(D-14) |
| 제목·초록·서지정보 | 서버 보조 조회는 MVP 제외(결정 D-1) | 도입 시 데이터 출처와 이용 조건 |
| 질문 | 먼저 `/v1/plan`으로 전달되어 LLM에 이전 대화와 함께 들어가고, 근거가 필요하면 `/v1/chat`으로 다시 전달됨. 질문과 답변은 서버에 한 번만 저장(D-4, D-22) | 보존 기간·삭제 정책·제3자(LLM 제공자) 처리 정책 |

"로컬 우선"은 "데이터가 절대 브라우저 밖으로 나가지 않습니다"는 뜻이 아닙니다.

실제 전송 경계를 코드와 사용자 안내에서 일치시켜야 합니다.

## 5. 설계상 주요 경계

- Parser는 출처별 HTML 구조를 공통 문서 모델로 변환합니다.
- Cache는 문서 데이터를 저장합니다.
- Trail Service는 사용자의 탐색 이력과 관계를 관리합니다.
- Retriever는 후보 근거를 검색합니다.
- Context Builder는 근거를 생성 모델 입력으로 구성합니다.
- Generator는 답변을 생성합니다.

이 책임들을 하나의 UI 컴포넌트나 전역 Store에 모두 넣지 않습니다.

## 6. 미결정 아키텍처 질문

- (해소, 결정 D-6) 페이지 단위의 여러 독립 Trail을 지원합니다. 규칙은 04 §10 참고.
- 탐색 순서와 인용 그래프를 검색 점수에 어떤 방식으로 반영할 것인가? (E3의 C1·C2 오프라인 측정에서 유의한 이득이 없었고 제품에는 넣지 않았습니다, 03 §4.1)
- (해소, 결정 D-10) 임베딩은 브라우저에서 생성합니다.
- (현황) 로컬 검색 인덱스는 외부 라이브러리 없이 메모리의 Dense 유사도 계산이며 chunk 임베딩만 IndexedDB에 영속화합니다. 규모가 커질 때의 색인은 정하지 않았습니다.
- (해소, 결정 D-1) 서버 fallback은 MVP에서 제외합니다.
- (해소, 결정 D-13, D-14) 검색된 원문 일부를 생성 API에 전달하는 범위는 §2.9 API 계약, 서버는 저장하지 않습니다.
- (일부 구현) 사용자가 Trail 데이터를 삭제할 수 있는가? Trail 메뉴 설정에서 기간별(전체·1시간·24시간·7일)로 지웁니다. 논문 캐시는 TTL로 지워지고 사용자가 고르는 삭제는 없습니다. 자동 삭제·보존 한도와 데이터 내보내기는 없습니다(05 KI-41).
