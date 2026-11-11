# System Architecture

## 1. 아키텍처 개요

시스템은 크게 두 영역으로 나뉜다.

1. **Local Layer**: 브라우저에서 사용자가 열람하는 논문을 파싱·저장하고, Local Reading Trail을 대상으로 검색한다.
2. **Generation Server**: 프론트엔드가 정제한 chunk와 질문을 받아 답변을 생성하고 대화 이력을 보관한다. 서버 측 메타데이터 fallback은 MVP에서 제외한다(04 §11, 결정 D-1).

로컬 우선 접근은 원문 전체를 중앙 서버에 수집하는 의존도를 줄이기 위한 설계 방향이다.

다만 실제 네트워크 요청에서 어떤 데이터가 서버로 전송되는지는 별도로 명시해야 한다.

## 2. 주요 구성 요소

### 2.1 Browser Extension UI

책임:

- 현재 탭 및 논문 페이지 식별
- 논문 읽기 UI와 보조 패널 제공
- 인용 정보 및 참고문헌 상호작용
- 사용자 질문 입력
- 검색 근거 및 답변 표시

UI는 파싱·검색·생성의 세부 구현을 직접 소유하지 않고 적절한 서비스 계층에 위임한다.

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

위 코드는 설계 예시다. 실제 코드의 타입 및 필드와 다를 수 있으므로 구현 시 기존 모델을 확인한다.

파싱 시 원문의 인용 식별자와 참고문헌 식별자 사이의 매핑을 보존한다.

`referenceOrder`처럼 본문에서 처음 등장한 순서를 별도로 기록하는 것도 고려한다.

### 2.3 Local Paper Cache

브라우저 저장소(현재 구현 논의에서는 IndexedDB 사용)를 통해 논문 데이터를 보존한다.

저장 데이터 후보:

- Paper metadata
- Paper sections / paragraphs
- Citation items
- References
- Chunks
- Embeddings
- Parser version
- Cache timestamps

캐시와 Trail 관계는 구분한다.

캐시는 문서 데이터를 저장하고, Trail은 사용자의 탐색 및 문헌 간 관계를 나타낸다.

### 2.4 Local Reading Trail Service

책임:

- 방문한 논문 식별 및 기록
- Trail에 포함된 논문 집합 관리
- 탐색 순서와 문헌 간 관계 보존
- 특정 Trail의 검색 대상 논문 목록 제공

데이터 모델은 최소한 다음 관계를 구분해야 한다.

- `VISITED`: 사용자가 해당 논문을 방문함
- `CITES`: 한 논문이 다른 논문을 인용함
- `NAVIGATED_TO`: 사용자가 한 논문에서 다른 논문으로 이동함

서지학적 인용 관계와 사용자의 실제 탐색 행위를 같은 간선으로 취급하지 않는다.

### 2.5 Chunking and Embedding

청킹은 문서 구조를 최대한 보존한다.

검토할 전략:

- 섹션·문단 기반 구조 인식 청킹
- 문단 길이가 너무 긴 경우의 추가 분할
- 인접 문단 문맥을 위한 overlap
- 청크에 paperId, sectionId, referenceIds 등 메타데이터 연결

Embedding은 Dense Retrieval을 도입할 때 사용한다.

모델, 실행 위치, 저장 형식, 차원은 아직 확정되지 않았다.

### 2.6 Retrieval Layer

Retriever는 검색 전략을 교체할 수 있도록 독립된 구성 요소로 둔다.

책임:

- 질의와 Trail 문헌을 입력받는다.
- 검색 후보를 반환한다.
- 각 결과에 문헌·섹션·문단 및 인용 연결 메타데이터를 보존한다.
- 검색 점수와 사용한 전략을 기록할 수 있다.

검토 가능한 구성:

- BM25 Retriever
- Dense Retriever
- Hybrid Retriever
- RRF 등 후보 결합
- Decision Model 또는 별도 Reranker

초기 기준선은 단순한 BM25 또는 passthrough 구현 등으로 시작할 수 있다. 구체적 선택은 실험 설계와 현재 데이터 규모를 고려해 결정한다.

검색 전략의 주요 한계:

- BM25 + Reranker는 BM25가 후보로 가져오지 못한 근거를 복구할 수 없다.
- Dense Retrieval은 어휘가 다르게 표현된 의미상 관련 문단을 찾는 데 도움을 줄 수 있다.
- Hybrid Retrieval은 후보 검색을 보완할 가능성이 있지만 복잡도와 지연시간이 증가한다.
- Reranker는 후보 품질에 의존한다.

### 2.7 Context Builder

Retriever 결과를 생성 모델이 소비할 수 있는 근거 컨텍스트로 구성한다.

각 근거는 가능하면 다음 정보를 포함한다.

- 원문 텍스트
- paperId / title
- section heading
- chunkId
- 연결된 referenceIds
- 검색 점수 또는 순위
- 현재 질문과의 관련성 정보

인용 설명을 위한 컨텍스트는 다음 세 종류를 구분한다.

1. 현재 논문의 citation context
2. 인용 대상 논문의 초록 또는 본문 근거
3. Local Reading Trail의 관련 문헌 근거

### 2.8 Generation Layer

Generator는 Context Builder가 구성한 근거와 질문을 입력받아 답변한다.

권장 출력 원칙:

- 근거에 없는 사실을 단정하지 않는다.
- 직접 인용 문맥과 모델의 해석을 구분한다.
- 서로 다른 문헌의 주장을 혼합하지 않는다.
- 근거가 부족하면 부족하다고 알린다.
- 가능하면 원문 위치로 이동할 수 있는 식별자를 반환한다.

### 2.9 Generation Server

책임 (결정 D-3, D-4, D-5):

- 질문, 인용 문맥, 근거 chunk(evidenceId, chunkId 포함)를 받아 SSE로 답변을 스트리밍한다.
- 서버가 발급하는 익명 Bearer 토큰으로 사용자를 구분하고, 대화는 (사용자, conversation)으로 키잉한다. conversationId는 Trail과 1:1이다.
- 대화 이력을 서버에 보관하고 LLM 호출에 포함한다. 보존 기간, 삭제 정책, 이력 길이 상한은 미정이다.
- 임베딩, 논문 전체 본문, Trail 구조는 전송하지 않는다.

제외된 설계: 초기에 검토한 서버 측 fallback(Kùzu 인용 그래프, DuckDB/AMiner 메타데이터, 제목·초록 임베딩)은 MVP에서 제외한다(결정 D-1). 기존 backend 구현은 폐기한다(결정 D-2).

호스팅 방식과 로그·보존 정책은 미결정이다. 질문과 답변이 서버에 저장되고 LLM 제공자로 전달됨을 사용자에게 고지해야 한다.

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
Query Context / Current Paper
    |
    v
Select Trail Papers
    |
    v
Retriever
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

설계 문서와 실제 구현에서 다음을 명확히 구분한다.

| 데이터 | 기본 처리 방향 | 결정이 필요한 사항 |
|---|---|---|
| 원문 HTML / 본문 | 브라우저에서 파싱 | 저장 가능 범위와 보존 기간 |
| 파싱된 문단 | 로컬 저장 우선 | 일부 텍스트가 서버로 전송되는지 |
| 임베딩 | 로컬 저장 후보 | 임베딩 생성 위치 및 외부 전송 여부 |
| 검색된 청크 | RAG 컨텍스트 후보 | 전송 범위는 정제된 chunk로 한정(결정 D-3). 보존·로그 정책은 미정 |
| 제목·초록·서지정보 | 서버 보조 조회는 MVP 제외(결정 D-1) | 도입 시 데이터 출처와 이용 조건 |
| 질문 | 생성 API로 전달될 수 있음 | 로그·보존·제3자 처리 정책 |

"로컬 우선"은 "데이터가 절대 브라우저 밖으로 나가지 않는다"는 뜻이 아니다.

실제 전송 경계를 코드와 사용자 안내에서 일치시켜야 한다.

## 5. 설계상 주요 경계

- Parser는 출처별 HTML 구조를 공통 문서 모델로 변환한다.
- Cache는 문서 데이터를 저장한다.
- Trail Service는 사용자의 탐색 이력과 관계를 관리한다.
- Retriever는 후보 근거를 검색한다.
- Context Builder는 근거를 생성 모델 입력으로 구성한다.
- Generator는 답변을 생성한다.

이 책임들을 하나의 UI 컴포넌트나 전역 Store에 모두 넣지 않는다.

## 6. 미결정 아키텍처 질문

- (해소, 결정 D-6) 페이지 단위의 여러 독립 Trail을 지원한다. 규칙은 04 §11 참고.
- 탐색 순서와 인용 그래프를 검색 점수에 어떤 방식으로 반영할 것인가?
- 임베딩을 브라우저에서 생성할 것인가, 서버에서 생성할 것인가?
- 로컬 검색 인덱스는 어떤 라이브러리 또는 자료구조로 구현할 것인가?
- (해소, 결정 D-1) 서버 fallback은 MVP에서 제외한다.
- 검색된 원문 일부를 생성 API에 전달하는 정책과 범위는 무엇인가?
- 사용자가 문헌 및 Trail 데이터를 내보내거나 삭제할 수 있는가?
