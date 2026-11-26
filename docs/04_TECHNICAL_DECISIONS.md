# Technical Decisions and Open Questions

## 1. 상태 표기 규칙

- **DECIDED**: 프로젝트에서 명시적으로 결정된 사항
- **IN USE**: 현재 코드 또는 실행 환경에서 사용 중인 것으로 확인된 사항
- **PROPOSED**: 도입을 권장하거나 검토 중인 설계
- **OPEN**: 아직 결정되지 않은 사항
- **REJECTED**: 검토 후 채택하지 않기로 한 사항

문서나 대화에서 언급되었다는 이유만으로 DECIDED 또는 IN USE로 승격하지 않는다.

## 2. 현재까지 확인된 기술 맥락

다음은 최근 구현 논의에서 확인된 맥락이다. 최신 코드와 다를 수 있으므로 변경 시 저장소를 확인한다.

| 영역 | 상태 | 설명 |
|---|---|---|
| Browser Extension | IN USE | 브라우저 확장 기반 UI |
| Frontend | IN USE | TypeScript 기반 프로젝트 |
| UI Framework | IN USE | Svelte 관련 컴포넌트 및 Store 사용 |
| arXiv Parsing | IN USE / 개선 중 | arXiv 전용 파서와 참고문헌 추출 |
| Local Cache | IN USE | IndexedDB 및 idb 사용 |
| RAG Client | IN USE | sendRagQuery 및 SSE 응답 처리 |
| Paper Cache | IN USE / 개선 중 | globalPaperCache 관련 구현 |
| Citation UI | IN USE / 개선 중 | Citation Popover 및 Reference 정보 표시 |
| Retriever Abstraction | PROPOSED | 검색 전략 교체를 위한 인터페이스 분리 |
| Local Trail Retrieval | IN USE / 임시 | 검색 범위는 확정 노드 + 지금 읽는 논문의 chunk를 한 목록으로 합친 것이다(`trailNodes`, 평평한 목록). 관계 정보를 쓰는 검색(C1·C2)은 오프라인 측정만 했고 제품에는 없다(03 §4.1). 실제 사이드패널 확인은 없다(05 KI-39) |
| Dense Embedding | IN USE (제품 로컬 검색) | 브라우저 로컬 실행(D-10), 가중치 `multilingual-e5-small` q8(D-12), 한국어 질문을 위해 Dense가 필요하다(D-9). 임베딩은 IndexedDB에 영속화한다(코드, 05 §3.3). 영속화의 보존·용량 정책은 미확정이다(05 KI-40). 순위 민감도(KI-27)가 있고 q8 대 fp32의 검색 수준 비교는 없다 |
| Trail 저장 | IN USE / Needs Verification | IndexedDB `trails` 스토어(DB v5), Trail 메뉴와 기간별 삭제. 보존 한도·자동 삭제는 없고 정책은 OPEN(05 KI-41) |
| Backend Graph | REJECTED | MVP 범위에서 제외 (결정 D-1, D-2) |
| Metadata Database | REJECTED | MVP 범위에서 제외 (결정 D-1, D-2) |

IN USE 표시는 프로젝트 대화에서 해당 기술이 사용 중인 것으로 언급되었다는 뜻이다. 실제 저장소의 최신 상태를 보증하지 않는다.

## 3. 데이터 모델 관련 제안

### 3.1 Paragraph-level Citation Mapping

상태: PROPOSED

문단 단위로 인용 식별자를 보존하는 구조를 권장한다.

```ts
interface PaperParagraph {
  text: string;
  referenceIds: string[];
}
```

기존에 `paragraphs: string[]`를 사용한다면, 문단 텍스트와 해당 문단에서 언급한 참고문헌 ID를 함께 보존할 수 있다.

### 3.2 Reference Order

상태: PROPOSED

본문에서 처음 등장한 인용 순서를 `referenceOrder` 등으로 별도 보존하는 방안을 고려한다.

참고문헌 목록의 원래 순서, 본문에서의 첫 등장 순서, UI 표시 순서는 서로 다른 개념일 수 있다.

### 3.3 Chunk Metadata

상태: PROPOSED

검색 결과에서 문헌 및 인용 관계를 추적할 수 있도록 청크에 다음 메타데이터를 연결하는 방안을 권장한다.

- paperId
- sectionId
- chunkId
- referenceIds

### 3.4 Retrieved Context

상태: PROPOSED

검색 결과는 단순 문자열이 아니라 원문 위치와 연결된 구조로 반환하는 것이 좋다.

예시:

```ts
interface RetrievedContext {
  chunkId: string;
  paperId: string;
  text: string;
  sectionHeading?: string;
  referenceIds: string[];
  score?: number;
}
```

실제 타입은 기존 코드 구조를 확인한 뒤 조정한다.

### 3.5 정규 paperId와 식별자 인덱스

- 상태: PROPOSED (코드에는 구현되어 있다: `paperId`는 버전 없는 arXiv ID, `papers` 스토어의 식별자 인덱스. 사용자 확정 기록은 없다)
- 날짜: 2026-11-11
- 맥락: paperId가 URL에서 온 값(`2401.12345v2`)이라 버전에 따라 캐시 항목이 갈라지고, 참고문헌의 `arxivId`(버전 제거됨)와 일치하지 않는다.
- 선택지: (a) 버전 포함 유지하고 비교 시마다 제거 / (b) paperId를 버전 없는 arXiv ID로 통일
- 결정: (b). `paperId`는 버전 접미사를 제거한 arXiv ID로 통일한다. `papers` 스토어에 `identifiers.arxivId / doi / openAlexId` 인덱스를 두고 식별자로 paperId를 조회한다.
- 결정 이유: 같은 논문의 여러 버전을 한 항목으로 취급해야 Trail 포함 여부 판정과 참고문헌 매칭이 단순해진다.
- 장점: 비교 규칙이 한 곳에 모인다. 식별자로 "이미 읽은 논문인가"를 효율적으로 확인할 수 있다.
- 단점 및 위험: 버전별 본문 차이는 보존되지 않는다(마지막 파싱이 덮어씀, 파싱한 버전은 `sourceUrl`에만 남음). 신형 ID만 지원한다. 기존에 버전 접미사 키로 저장된 레코드는 조회되지 않는다.
- 영향을 받는 모듈: pageClassifier, arxivParser, globalPaperCache, chatStore
- 재검토 조건: 버전 간 비교가 필요한 기능이 생길 때, 구형 arXiv ID 지원이 필요할 때

### 3.6 저장 레코드 버전 관리 (parserVersion)

- 상태: PROPOSED (코드에는 구현되어 있다: `PARSER_VERSION` 4. 사용자 확정 기록은 없다)
- 날짜: 2026-11-11
- 맥락: chunk에 `referenceIds`가 추가되면, 이전에 저장된 레코드의 `referenceIds=[]`가 "인용 없음"인지 "정보 없음"인지 구분되지 않는다.
- 선택지: (a) 새 필드를 optional로 두기 / (b) DB 업그레이드 시 일괄 마이그레이션 / (c) `parserVersion`을 두고 읽을 때 정규화
- 결정: (c). `CachedPaper.parserVersion`을 두고, 없는 레코드는 읽을 때 1로 정규화한다. 저장된 레코드는 수정하지 않는다.
- 결정 이유: (b)는 업그레이드 콜백이 실패하면 DB 전체가 열리지 않고 검증 수단도 약하다. (a)는 소비 측 null 처리를 늘린다. 레코드는 논문을 다시 열면 새 버전으로 덮어써지므로 정규화를 읽기 쪽에 두는 것으로 충분하다.
- 장점: 데이터를 삭제·변형하지 않는다. 정규화가 순수 함수라 테스트 가능하다.
- 단점 및 위험: 소비 측(Retriever)이 낮은 parserVersion의 chunk를 신뢰하지 않도록 지켜야 한다. 파서 버전에 따른 만료는 없다. 마지막 방문 뒤 30일이 지난 논문을 지우는 TTL(사용자 요청 2026-11-26, 임시 값, 05 §3.2)이 있어 오래된 버전의 레코드도 결국 사라진다.
- 영향을 받는 모듈: globalPaperCache, 이후 Retriever
- 재검토 조건: 파서 출력이 다시 바뀔 때(버전을 올리고 재파싱 정책 결정)

## 4. Retriever 설계

상태: PROPOSED

검색 전략이 바뀌어도 호출 측 코드가 크게 변하지 않도록 인터페이스를 분리한다.

구현된 인터페이스(`frontend/src/lib/retrieval/types.ts`):

```ts
export interface Retriever {
  readonly name: string;
  retrieve(query: RetrievalQuery, chunks: TrailChunk[]): Promise<RetrievalResult>;
}
// RetrievalQuery  = { text, topK? }
// RetrievalResult = { strategy, contexts: RetrievedContext[], elapsedMs, candidateCount, stages? }
```

- 질의를 객체로 두어 이후 인용 문맥 등 입력을 추가해도 시그니처가 바뀌지 않게 한다.
- 결과에 전략 이름, 소요 시간, 조합 전략의 중간 단계 후보(`stages`)를 담아 실험을 기록한다.
- 검색 범위(현재 논문 / Trail)는 호출 측이 chunk 목록으로 정한다. Retriever는 범위를 판단하지 않는다.
- chunkId는 논문 안에서만 유일하므로 논문 간 구분에는 `chunkKey(paperId#chunkId)`를 쓴다.
- 색인 영속화는 비용이 있는 Dense 임베딩에만 `EmbeddingStore`로 두었다. 라이브러리 기본은 메모리 저장소이고, 제품 경로는 IndexedDB를 쓰는 `PersistentEmbeddingStore`를 주입한다(IndexedDB를 쓸 수 없으면 메모리). BM25는 현재 규모에서 호출마다 통계를 계산하며 제품 경로에는 연결하지 않았다.

구현 현황(전략 선택은 여전히 실험 대상이며, 아래 구현이 있다고 해서 채택된 것은 아니다):

| docs/03 §6 조건 | 구현 | 비고 |
|---|---|---|
| 하한 기준선 | `PassthroughRetriever` | 질문을 보지 않음 |
| 1. BM25 only | `Bm25Retriever` | 외부 의존성 없음, k1/b는 튜닝하지 않은 기본값 |
| 2. BM25 + Decision | `RerankingRetriever` + `Reranker` 인터페이스 | 재정렬 모델 구현은 없음 |
| 3. Dense only | `DenseRetriever` + `Embedder` 인터페이스 | 제품 로컬 검색이 이 구성을 쓴다. 임베딩은 `Embedder`로 주입하고 제품은 Web Worker에서 도는 `multilingual-e5-small`(D-10, D-12)이다 |
| 4. BM25 + Dense + 결합 + Decision | `HybridRetriever`(RRF) + `RerankingRetriever` 조합 | |
| 평가 | `evaluateRetriever`, `compareRetrievers` | Recall@K, Precision@K, MRR, NDCG@K, 지연시간. 데이터셋은 없음. 코드에만 있고 실험 하네스(`experiments/`)는 이 함수를 쓰지 않았다. E1·E3·RQ2에서 실제로 쓴 지표는 03 §4~§5, D-30 |

소비 측 주의: `RetrievedContext.referenceIds`는 parserVersion 1 레코드에서 `[]`가 "정보 없음"이다(§3.6). 현재 `TrailChunk`는 parserVersion을 담고 있지 않으므로, 인용 관계를 활용하는 검색(Relation-aware)을 만들 때 `TrailChunk`에 parserVersion을 추가해야 한다.

초기 구현은 기준선 Retriever로 시작하고, BM25, Dense, Hybrid, Reranker 등을 독립적으로 실험할 수 있다.

책임 분리:

- Retriever: 질문과 후보 문헌/청크를 입력받아 근거를 검색한다.
- Context Builder: 검색 결과를 Generator 입력으로 구성한다.
- Generator: 근거 기반 답변을 생성한다.

`chatStore` 또는 UI 컴포넌트가 검색 알고리즘의 세부사항을 직접 소유하지 않도록 한다.

## 5. 검색 전략 후보

| 전략 | 상태 | 주요 고려사항 |
|---|---|---|
| BM25 | PROPOSED | 구현 및 기준선 구성이 비교적 단순, 어휘 불일치에 취약 |
| Dense Retrieval | IN USE (제품 로컬 검색) | 의미상 유사 표현 검색 가능, 한국어 질문은 BM25 후보가 0개라 필요(D-9). 임베딩 생성·저장·실행 비용. 논문 1편 비교(실험 A)에서 Dense ≥ BM25이고 Hybrid는 Dense보다 낫지 않았다(소규모, 05 §6). 다른 전략과의 최종 비교는 아직 아니다 |
| BM25 + Decision | OPEN | 1차 검색 후보의 재정렬, 후보 누락 문제는 해결하지 못함 |
| Hybrid + Reranker | OPEN | 검색 범위 보완 가능성, 복잡도와 지연시간 증가 |
| RRF | OPEN | 서로 다른 검색 순위 결합 후보 |

Microsoft Decision-1과 vLLM Semantic Router의 Decision 3.0/d3는 이름이 비슷해도 별도 모델 및 프로젝트로 취급한다.

특정 모델을 선택하기 전에 공식 문서, 라이선스, 모델 크기, 실행 비용, 현재 API 및 배포 가능성을 다시 확인한다.

## 6. Backend / Data Source 후보

### Kùzu

상태: REJECTED (MVP 범위에서 제외, 결정 D-1 / D-2)

논문 및 인용 관계를 그래프 형태로 질의하는 저장소 후보.

검토할 사항:

- 데이터 모델과 그래프 스키마
- 노드 및 간선 규모
- 업데이트 방식
- 브라우저 로컬 데이터와 서버 그래프의 연결 방식

### DuckDB + AMiner CS

상태: REJECTED (MVP 범위에서 제외, 결정 D-1 / D-2)

논문 제목, 초록, 메타데이터 및 벡터 검색 보조 데이터의 저장·조회 후보.

검토할 사항:

- 실제 제공 필드와 본문 수록 여부
- 데이터셋 버전 및 최신성
- 이용 조건과 라이선스
- 벡터 검색 기능 및 인덱싱 전략

이 구성은 확정된 서버 아키텍처가 아니며, 현재는 채택하지 않는다. 이후 필요성이 확인되면 재검토한다.

## 7. 데이터 처리 정책

상태: OPEN — 제품 출시 전 결정 필요

다음 항목을 명시적으로 결정해야 한다.

- 원문 HTML을 로컬에 저장하는가?
- 파싱된 본문 문단을 얼마나 오래 보관하는가?
- 임베딩은 브라우저에서 생성하는가?
- 임베딩이 외부 서버로 전송되는가?
- 검색된 청크 중 어떤 범위가 LLM API로 전달되는가?
- 질문 및 검색 컨텍스트가 API 제공자 로그에 남는가?
- 사용자는 논문 캐시와 Trail을 개별 삭제할 수 있는가?
- 서버 측 메타데이터의 출처와 사용 권한은 무엇인가?

로컬 처리 여부와 서버 전송 여부를 혼동하지 않는다. 특히 검색된 본문 일부를 생성 API로 보내는 경우 해당 데이터 전송을 명시해야 한다.

현재 구현이 위 질문에 주는 답(2026-11-26 기준, 정책으로 확정된 것과 구분한다):

| 질문 | 현재 구현 | 정책 상태 |
|---|---|---|
| 원문 HTML 저장 | 저장하지 않는다. 파싱 결과(chunk·인용·참고문헌)만 IndexedDB에 둔다 | 코드 사실 |
| 파싱된 본문 보관 기간 | 마지막 방문 뒤 30일이 지나면 논문과 임베딩을 지운다 | 임시 값(사용자 요청). 근거 있는 튜닝 아님 |
| 임베딩 생성 위치·외부 전송 | 브라우저에서 생성(D-10), 서버로 보내지 않음(D-3) | DECIDED |
| LLM API로 가는 청크 범위 | 근거 chunk 최대 10건·8,000자와 인용 참고문헌 서지정보(D-13). 질문은 `/v1/plan`과 `/v1/chat`에 전달 | DECIDED |
| 서버·제공자 로그 | 서버는 근거 본문을 저장·로그하지 않는다(D-14). 제공자 쪽 보존은 확인하지 못했다 | 제공자 정책 미확인 |
| 사용자의 삭제 | Trail은 Trail 메뉴 설정에서 기간별(전체·1시간·24시간·7일). 논문 캐시는 TTL뿐이고 사용자가 고르는 삭제는 없다. 서버에 이미 전송된 대화 이력은 지우는 API가 없다 | 자동 삭제·보존 한도는 OPEN(05 KI-41), 서버 삭제 API는 Planned |
| 서버 측 메타데이터 | 사용하지 않는다(D-1) | DECIDED |

## 8. 현재 우선순위 제안

2026-11-11 시점의 제안이다. 1~7은 대부분 구현되었고 8은 05 §6의 실험으로 진행했다. 현재의 다음 작업은 `docs/05_IMPLEMENTATION_STATUS.md` §9가 기준이다.


1. 현재 저장소의 데이터 모델과 실제 데이터 흐름 확인
2. Paper / Section / Paragraph / Citation / Reference 간 식별자 관계 안정화
3. 문단 단위 citation mapping 구현 또는 검증
4. Trail에 포함된 paper ID 목록을 제공하는 서비스 정의
5. Retriever 인터페이스와 기준선 구현
6. 검색 결과의 근거 위치 및 reference 연결 보존
7. Context Builder와 Generator 경계 정리
8. 검색 전략별 실험

## 9. 의사결정 기록 템플릿

새로운 기술적 결정을 내릴 때 아래 형식으로 추가한다.

### [결정 제목]

- 상태: DECIDED / PROPOSED / OPEN / REJECTED
- 날짜:
- 맥락:
- 선택지:
- 결정:
- 결정 이유:
- 장점:
- 단점 및 위험:
- 영향을 받는 모듈:
- 재검토 조건:

## 10. 확정된 범위 결정 (2026-11-11 ~ 2026-11-18)

사용자가 확정한 결정이다. 상태는 모두 DECIDED이며, 구현 여부는 별도로 관리한다.

| ID | 결정 |
|---|---|
| D-1 | Backend Fallback(서버 측 메타데이터·초록 보조 조회)은 MVP에서 제외한다. |
| D-2 | 기존 backend 구현은 "이전 시도"로 보고 폐기한다. 코드 삭제는 별도 승인 후 수행한다. `scripts/`와 `backend/`는 2026-11-16 승인에 따라 삭제했다(git history에서 복구 가능). |
| D-3 | 생성 API에는 프론트엔드에서 정제한 chunk만 전송한다. 임베딩, 전체 본문, Trail 구조는 전송하지 않는다. |
| D-4 | 대화 이력은 서버가 보관하고, LLM 호출에는 이력을 포함한다. 보존 기간과 삭제 정책은 미정이다. 이력 길이는 글자 예산으로 제한한다(D-17, 임시 값). |
| D-5 | 사용자 분리는 서버가 발급하는 익명 Bearer 토큰으로 한다. 대화는 (사용자, conversation)으로 키잉하고 conversationId는 Trail과 1:1이다. 계정 로그인은 보류한다. |
| D-6 | Trail은 페이지 단위로 개별 생성한다. 규칙은 아래 요약 참고. |
| D-7 | 인용 대상 본문이 Trail에 없으면, 관련도가 임계 이상인 후보 상위 k개를 답변 말미에 "Trail에 연동하려면 열어 보세요" 링크로 제시한다. 점수 산출 방식, 임계값, k는 OPEN. |
| D-8 | Trail의 로그인 기반 서버 동기화는 이번 단계에서 도입하지 않는다. ID는 UUID, `updatedAt`만 선반영한다. |
| D-9 | 사용자 질문 언어에 한국어를 포함한다. 논문 본문은 영어다. 한국어 질문만으로 영어 본문을 BM25 검색하면 후보가 0개이므로 교차언어 1단계(다국어 Dense)가 필요하다. |
| D-10 | 브라우저 안에서 모델을 실행하기 위한 `@huggingface/transformers`(onnxruntime-web 포함) 의존성 추가를 허용한다. 필요하면 manifest `offscreen` 권한 추가도 허용한다. 후보 chunk를 재정렬 API로 전송하는 안은 승인하지 않았다(D-3 경계 유지). |
| D-11 | 로컬 모델 실행을 위해 manifest에 `content_security_policy.extension_pages`의 `'wasm-unsafe-eval'`과 `cross_origin_embedder_policy`·`cross_origin_opener_policy`를 추가한다. |
| D-12 | 임베딩 모델 가중치는 확장에 포함해 배포한다(런타임 허브 다운로드 안 함). 공식 출처는 원 모델 [`intfloat/multilingual-e5-small`](https://huggingface.co/intfloat/multilingual-e5-small)과 그 ONNX 변환본을 담은 허브 저장소 `Xenova/multilingual-e5-small`이다(병기, 2026-11-16 사용자 결정). 가중치는 저장소에 커밋하지 않고(.gitignore) `frontend/`에서 `npm run model:install`로 해시를 확인하며 복사한다. 라이선스(2026-11-16 사용자 확인): 원 모델 `intfloat/multilingual-e5-small`은 MIT, `Xenova/multilingual-e5-small`은 별도 라이선스 표기가 없다. 작업 환경은 허브에 접근할 수 없어 직접 확인하지 못했다. |
| D-13 | 생성 API로 보내는 근거 범위(2026-11-16 승인). 근거 chunk마다 `evidenceId`, `paperId`, `chunkId`, `sectionHeading`, `text`, `referenceIds`를 보낸다. 그 chunk가 인용한 참고문헌에 한해 `{paperId, refKey, label, title, authors, year}`를 함께 보낸다. 보내지 않는 것: `rawText`, URL, DOI, 임베딩, 검색 점수, Trail 구조, 전체 본문, 논문 전체 참고문헌 목록. 필드 정의는 02 §2.9 |
| D-14 | 서버는 근거 chunk(`text`, 참고문헌 메타데이터)를 저장하지 않고 로그에도 남기지 않는다. 저장하는 것은 질문과 답변뿐이다(D-5의 세부안 확정, 2026-11-16) |
| D-15 | 생성 서버는 기존 `backend/`를 개조하지 않고 새로 만든다(`server/`, 2026-11-16). 기존 `backend/`는 폐기(D-2)했고 이후 삭제했다 |
| D-16 | 답변 생성·계획 모델은 `gpt-6-luna`(사업단이 제공한 OpenAI API 키, 엔드포인트 `https://api.openai.com/v1`)로 한다(사용자 결정 2026-11-18). 이전에는 기존 backend와 같은 `openai/gpt-oss-120b`(Groq)를 유지했다(2026-11-16). 바꾸는 이유: Groq 무료 티어는 일일 토큰 한도가 시간에 따라 조금씩 회복되어(약 139토큰/분) 계획기 평가 한 번도 하루에 끝낼 수 없었고, 프로젝트를 공개하지 않고 RQ3까지만 수행하므로 한 모델로 모든 실험을 통일하는 편이 결과 해석에 낫다. 서버에는 OpenAI 호환 어댑터(`GENERATOR=openai`)를 두고 모델·엔드포인트·키·요청 파라미터는 환경변수(`LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_TOKEN_PARAM`, `LLM_TEMPERATURE`)로 바꾼다. `gpt-6-luna`는 `max_tokens` 대신 `max_completion_tokens`를 요구하고 temperature 0을 받지 않아 `LLM_TOKEN_PARAM=max_completion_tokens`, `LLM_TEMPERATURE=1`이 필요하다(사용자 보고와 ping 확인). 코드의 기본값(Groq, `openai/gpt-oss-120b`)은 바꾸지 않았고 환경변수가 우선한다. 모델 이름과 단가는 사용자가 알려 준 값이라 제공자 문서로 확인하지 못했다. temperature 1 고정이라 실행마다 결과가 달라진다. 질문, 근거 문단, 서지정보, 이전 대화가 이 제공자로 전달되므로 프론트엔드 고지문에 명시한다. 계획기 평가 결과는 `gpt-6-luna` 기준이며 이전 모델의 결과와 직접 비교하지 않는다(05 §6 K~N) |
| D-17 | LLM 호출에 포함하는 대화 이력은 턴 수 대신 글자 예산으로 자른다. 최근 턴부터 담되 `MAX_HISTORY_TURNS`(20), `MAX_HISTORY_CHARS`(6000) 중 먼저 걸리는 쪽에서 멈추고, 오래된 턴을 통째로 버린다(요약 압축 없음). 두 값은 임시이며 모델 컨텍스트 한도와 실제 대화 길이로 검증하지 않았다 |
| D-18 | 구버전이 남긴 고아 캐시를 확장 시작 시 한 번 정리한다(사용자 승인 2026-11-16). IndexedDB `papers`의 버전 접미사 키(`2401.12345v2`) 레코드와 `chrome.storage.local`의 `trail_*` 항목만 지우고, 성공하면 `legacyCacheCleanupV1`을 남겨 다시 실행하지 않는다. 지운 논문 캐시는 다시 열면 정규 paperId로 새로 저장된다 |
| D-19 | 생성 서버는 환경변수를 우선하고 `.env` 파일(`server/.env` 또는 저장소 루트 `.env`)이 있으면 비어 있는 값만 채운다. 이를 위해 `python-dotenv`를 서버 의존성에 추가한다(사용자 승인 2026-11-18, 기존 backend가 쓰던 패키지). `.env`는 gitignore 대상이고 `server/.env.example`을 제공한다. 호스팅 환경의 환경변수가 우선하므로 D-15의 호스팅 분리와 충돌하지 않는다 |
| D-20 | 길이가 `MIN_SEARCHABLE_CHUNK_CHARS`(50자, 공백 정규화 후) 미만인 chunk는 로컬 검색 대상에서 제외한다(사용자 승인 2026-11-18). 그림·표 안 라벨이나 제목형 문구가 무관한 질의의 상위 결과를 차지하는 것을 막기 위함이다. 저장된 chunk와 `chunkId`는 바꾸지 않아 인용 위치·캐시에 영향이 없다. 50은 임시 값이며 실제 논문 분포(논문 1편, chunk 66개, 최소 20자, 중앙값 360자)로 검증하지 않았다 |
| D-21 | OpenAlex가 429로 한도 초과를 알리면 일정 시간(기본 1시간, Retry-After가 길면 그 값, 상한 24시간) 호출을 쉬고, 종료 시각을 `chrome.storage.local`(`openAlexCooldownUntil`)에 저장한다(사용자 승인 2026-11-18). 실패한 조회는 참고문헌 링크 캐시에 기록하지 않으므로, 쿨다운이 끝난 뒤 다시 조회한다. 외부 서비스·전송 범위는 바뀌지 않는다 |
| D-22 | 근거를 모으기 전에 검색 계획 단계를 둔다(사용자 승인 2026-11-18). `POST /v1/plan {conversationId, question}`이 `{action, queries[{id,text,scope,k}], reason}`를 SSE `plan` 이벤트로 돌려주고, 클라이언트는 검색어마다 로컬 검색해 순위 교대로 병합(중복 제거, 근거 10건 상한)한 뒤 기존 `/v1/chat`으로 보낸다. 근거 전송 범위(D-13)와 `/v1/chat` 계약은 바뀌지 않는다. 계획 요청에는 질문만 담는다. 계획 실패(시간 초과, 오류, 해석 불가)는 기존 방식(질문 그대로 top-5)으로 대체한다. 이유: 클라이언트 단독으로는 후속 질문의 맥락, 복합 질문의 분해, 근거 필요 여부를 알 수 없다(05 §6 F~J, 작은 표본·합성 조건). 효과는 실제 LLM으로 측정하지 않았다 |
| D-23 | 계획 단계의 로그·보존(사용자 승인 2026-11-18). 계획 요청은 대화 이력에 기록하지 않는다(질문은 `/v1/chat` 또는 직접 답변에서 한 번만 기록). 로그에는 질문, 검색어 본문, 이전 대화를 남기지 않고 개수·길이·action·scope만 남긴다(D-14의 연장). 보존 기간·삭제 정책은 D-4와 같이 미정이다 |
| D-24 | 계획기는 답변 생성기와 시그니처를 분리하고(`Planner.plan` / `Generator.stream`) 같은 모델(D-16의 `gpt-6-luna`; 최초 결정 시점에는 `openai/gpt-oss-120b`)을 쓴다(사용자 결정 2026-11-18). 질의별 k는 LLM이 정하지 않고 서버가 질의 개수로 정한다(1개 5, 2개 5, 3개 3, 4개 2. 임시 값, 미튜닝). 계획 제한 시간은 서버 8초, 클라이언트 10초(임시 값, 서버 경유 지연 미측정. 처음 3.5초·4초에서 완화). 별도 모델로 바꾸려면 모델·비용 결정이므로 다시 승인받는다 |
| D-25 | 논문 근거가 필요 없는 질문은 `no_retrieval`로 판단해 왕복 없이 같은 스트림에서 근거 없이 직접 답한다(사용자 결정 2026-11-18). 대상은 일반 개념 질문(논문이 그 개념을 다루더라도), 이전 답변의 번역·요약·재서술, 인사, 논문과 무관한 질문이다. 직접 답변은 논문에서 확인한 내용이 아님을 밝히고 근거 ID를 인용하지 않으며, 질문과 답변을 이력에 기록한다. 이 정책의 실제 동작은 프롬프트에 달려 있어 LLM으로 확인하지 않았다 |
| D-26 | 논문 전체를 묻는 질의(`scope: "global"`)에는 저장된 초록 chunk(섹션 제목 Abstract, 현재 읽는 논문 우선, 최대 3건)를 검색 결과 앞에 붙인다(사용자 승인 2026-11-18의 "초록 전달"을 이렇게 해석했다. 다르면 정정 필요). 새 저장·전송 필드는 없고 근거 chunk의 승인된 필드(D-13)로 `/v1/chat`에 실린다. 최초 인증 시 초록을 보내는 안은 채택하지 않았다. 3건과 "초록만 붙임"은 임시 값·임시 범위이며 `global` 질문에서의 효과는 측정하지 않았다 |
| D-27 | 검색어 번역 단계는 두지 않는다(사용자 결정 2026-11-18). 한국어 질의가 영어 질의보다 눈에 띄게 나쁘지 않았다(05 §6 J, 30개 소규모, 번역은 AI 작성·미검수) |
| D-28 | **PROPOSED** 계획 중 분류(action·scope·이전 대화 의존·복합)를 OpenAI Decisions API(`POST /v1/decisions`, 문서상 `gpt-6-luna`만 지원)로 하고, 검색어 생성이 필요한 질문(의존·복합 확률이 문턱 이상)과 Decisions 오류만 기존 생성형 계획기가 맡는 하이브리드(사용자가 방향 승인 2026-11-18). 나머지는 질문 원문이 검색어이고 생성 호출이 없다(계획기가 질문을 바꿔 recall이 낮아지는 문제를 피한다). 검색 생략은 P(no_retrieval)가 문턱 이상일 때만 한다(애매하면 검색). `PLANNER_MODE=decisions`로 켜고 기본값은 `generative`라 제품 동작은 그대로다. `/v1/plan` 응답 형식과 전송 범위는 바뀌지 않는다. 문턱 값은 임시·미튜닝이고 검색 품질(recall)은 측정하지 않았다. 생성형 계획기보다 낫지 않으면 폐기한다. 요청·응답 스키마는 공식 문서의 예시를 따랐으나 실제 제공자 호출은 사용자가 실행한 평가 1회뿐이다(05 KI-30) |
| D-29 | Flex 처리(`LLM_SERVICE_TIER=flex`, 비용 절반·느림·가끔 429)는 오프라인 평가에만 쓰고 사용자가 기다리는 `/v1/plan`·`/v1/chat`에는 쓰지 않는다. `LLM_FLEX_FALLBACK=1`이면 429에서 표준 처리로 한 번 재시도하며 이때는 표준 단가가 든다(사용자 제안·승인 2026-11-18, 사용 범위 한정은 구현 측 판단). 기본값은 등급을 보내지 않는다. 실제 지연·429 비율은 확인하지 않았고 지연을 재는 실행에는 쓰지 않는다 |
| D-30 | 평가 지표를 실제 측정에 맞게 정정한다(사용자 승인 2026-11-26, 제안서 프로젝트 `claude/10`). (A) E1 주 지표는 글자 예산 안 문항 hit이고 K 고정 Recall@K·Precision@K는 chunk 크기가 다른 비교에 쓰지 않으며 MRR·NDCG는 쓰지 않는다. (B) E3 주 지표는 층별 hit@5(검색)와 P·U·X·S·D1·D2(답변)다. (C) Evidence Coverage=P, Faithfulness=U, Citation Correctness=D1·D2·X(RQ2는 CC)로 정의하고 03 §5.2의 Evidence Coverage 정의를 바로잡았다. (D) RQ2는 Pb를 주 지표로 하고 Pa·X·S·과잉 거절을 명시한다. (E) 사용자의 유용성 등 평가는 이번 범위에서 하지 않고 "사용자 평가"는 채점자 일치도(보조)로 적는다. RQ4 문구는 바꾸지 않고 한계로 적었다. (F) 실험 순서(E3→E2→E1)와 chunker 고정, E1·E3 배치 차이를 03 §7 한계에 적었다. 연구 질문·비교군·문항·Gold·채점 지시문·기존 수치는 바꾸지 않았다 |

### D-6 요약

원래 결정(2026-11-11)과 현재 구현(2026-11-26)을 구분해 적는다. 아래 변경 ①②는 사용자 요청이다.

- "새 연결"은 새 Trail(새 대화) 시작이고, 이력 패널에서 기존 Trail을 선택하면 병합이다. **구현:** 이력 패널은 헤더의 more_vert 버튼이 여는 Trail 메뉴이고(이전 Trail 8개, 최근 대화순), "새로운 트레일 시작하기"가 새 Trail을 만든다.
- 논문을 열면(직접, 참고문헌 링크, 답변 말미 링크) 임시(tentative) 연결이며, 그 논문에서 질문을 작성하면 확정(confirmed) 연결이 된다. 질문 없이 다른 논문으로 옮기거나 패널을 닫으면 임시 연결은 삭제한다. **구현됨.**
- ① 병합은 병합하려는 페이지의 자체 Trail에 질문이 없을 때만 허용한다. **변경(사용자 요청 2026-11-26):** 이 조건을 없앴다. 질문이 있어도, 답변 생성 중이어도 이전 Trail로 옮길 수 있다. 지금 Trail은 마지막 상태로 이력에 남고(질문·확정 논문이 없던 빈 Trail은 지운다), 옮긴 Trail의 확정 노드와 지금 읽는 논문(임시)이 활성이 되며 이후 질문은 그 Trail의 대화로 이어진다.
- 이미 확정된 논문이 새로 열리면 이전 Trail을 불러올지 묻는다. **미구현**(05 §3.5).
- 검색 범위는 Trail별로 격리한다: 현재 페이지 + 활성 Trail의 confirmed 노드. **구현됨.**
- 이력은 IndexedDB(`trails` 스토어)에 영속화한다. **구현됨.** ② 사용자 요청으로 Trail 메뉴 설정에서 기간별(전체·1시간·24시간·7일) 수동 삭제를 둔다. 기간 기준은 Trail의 마지막 갱신 시각이고, "전체"는 확인 단계를 거친다. 자동 삭제와 보존 한도는 없다(05 KI-41).

### 미해결

- D-7의 점수 산출 방식, 임계값, k (기준선 실험 후 결정)
- 03의 RQ2 조건 B(인용 문장 + 인용 대상 초록): D-1이 제외한 것은 Trail 밖 논문의 서버 측 초록 조회이고, 인용 대상 논문이 Trail에 있으면 이미 저장된 초록 chunk(D-26)를 쓸 수 있어 C와 같은 전제에서 제품에서도 가능하다(다만 인용 대상 논문에 초록을 붙이는 클라이언트 단계는 현재 제품에 없다). 사용자가 B를 오프라인 참고 조건으로 진행하기로 했고(2026-11-21) 03은 이에 맞춰 수정했다(PR #21). 제품에 넣을지는 결정하지 않았다.
- 임베딩 실행 위치는 브라우저 로컬 실행으로 정했다(D-10). 모델 실행은 Web Worker로 옮겼고(PR #19), `offscreen` 권한은 manifest에 추가하지 않았다. 사용자가 사이드패널에서 확장의 모든 기능을 확인했다고 보고했으나(2026-11-22) 항목별 기록이 없어 Worker 로드와 실제 PC 속도는 확인된 것으로 적지 않는다(05 KI-33).
- 가중치 재배포 조건: 원 모델은 MIT이나 변환본(`Xenova`) 저장소에는 라이선스 표기가 없다. MIT 고지문과 Transformers.js(Apache-2.0), onnxruntime-web(MIT) 고지를 `frontend/public/THIRD_PARTY_NOTICES.txt`로 확장 패키지에 포함했다(사용자 지시, 2026-11-16). 모델 허브 페이지에 저작권자 표기가 없어 모델 MIT 전문의 저작권 줄은 `[저작권자 미확인]`으로 비워 두었다. 저작권자 확인 필요
- 생성 서버의 호스팅(PROPOSED: 호스팅을 `server/hosting/`로 분리해 교체 가능하게 하고 원래 방식인 로컬 서버 + cloudflared 터널을 기본 후보로 둔다. 확정 아님), LLM 제공자 비용·한도, 대화 보존 기간·삭제 정책, 익명 토큰 남용 방지(D-13~D-17로 계약과 서버 코드는 정했으나 이들은 미결정이다)
- 대화 이력 요약 압축(오래된 턴을 LLM으로 요약해 앞에 붙이는 방식)과 유휴 시간 기반 삭제(TTL)는 제안 단계다. 요약은 LLM 호출이 늘고 요약문이 근거 없는 서술이 될 수 있어 도입하지 않았다
