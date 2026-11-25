# Implementation Status

프로젝트의 **현재** 구현 상태를 표로 관리한다. 실제 코드와 테스트 결과가 기준이며, 확인되지 않은 기능은 완료로 표시하지 않는다. 문서와 코드가 어긋나면 코드를 기준으로 고친다. 결정의 기준은 `docs/04_TECHNICAL_DECISIONS.md` §10, 연구 질문과 평가는 `docs/03`이다. 세부 구현 내역과 설계 근거는 PR 본문에 둔다.

최종 갱신: 2026-11-26 (KST)

## 1. 기준점과 검증

| 항목 | 값 |
|---|---|
| 코드 기준점 | `progressed` = 37e8c39 (PR #23까지 병합, 이전 05 보관본 제거를 위해 2026-11-23 이력을 다시 썼다). `claude/dev`는 그 위에 이 문서 갱신과 임베딩 영속화·Trail 잠정/확정 커밋이 있다(PR #25) |
| `claude/wip` | 5a1395e. 실험 도구·결과, README 초안, 모델 고지문 수정이 있고 dev에는 없다(§7) |
| 프론트엔드 | `npm test` 171건 통과, `npm run build` 통과 (claude/dev 0da99ed, 2026-11-26, Node 22). 타입 검사(`tsc --noEmit`)는 이 변경과 무관한 기존 오류 3건이 있다(`chatStore` conversationId 타입, `pageLocator` 튜플, `transformersEmbedder` wasm) |
| 서버 | `unittest` 94건 통과 (PR #23 병합 시점 코드, 2026-11-23, Python 3.11) |
| 요구 버전 | Node 22.12+ (vite 8.3.6 engines), Python 3.10+ (3.9는 import에서 실패). 실행해 본 것은 Python 3.10·3.11·3.13이고 3.12는 실행하지 않았다. 서버 의존성은 `>=`로 고정하지 않았다 |
| 테스트 공백 | 파서(DOM)·IndexedDB(v4 업그레이드·`embeddings` 스토어 포함)·Svelte UI는 자동 테스트가 거의 없다. 합성 데이터와 저장한 arXiv HTML의 헤드리스 Chrome 실행으로 확인한 부분이 많다 |
| 사용자 확인 | 사용자가 사이드패널에서 확장의 모든 기능을 확인했다고 보고했다(2026-11-22). **항목별 기록은 없다.** README 설치·실행 절차는 사용자가 새 환경에서 직접 시험해 동작을 확인했다(2026-11-23, Python 3.13 Windows). 어느 항목을 어떤 논문으로 봤는지는 기록되지 않았다 |
| 실제 LLM | 이 환경에서는 호출할 수 없다. 실제 모델(`gpt-6-luna`) 호출은 모두 사용자가 실행했다(스모크 5건, E3 답변 321건, KI-35 312건, RQ2 177건, 계획기 평가) |
| 제품 성능 주장 | 하지 않는다. 아래 실험은 모두 소규모 탐색 평가이고 작성자가 같은 합성·미검수 라벨을 쓴 것이 많다 |

## 2. 상태 정의

| 상태 | 뜻 |
|---|---|
| Completed | 구현 및 검증 완료 |
| Completed* | 구현됨. 자동 테스트와 함께 **사용자가 직접 확인했다고 보고**했으나 항목별 기록은 없다 |
| In Progress | 구현 진행 중 |
| Planned | 구현 예정 |
| Blocked | 외부 의존성 또는 미해결 문제로 진행 불가 |
| Needs Verification | 코드는 있으나 실행·테스트로 충분히 검증되지 않음 |
| PROPOSED | 제안 상태. 확정하지 않았다 |
| Discarded | 폐기 |

## 3. 구현 현황

### 3.1 브라우저 확장

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| 기본 구조, 현재 페이지 접근 (`manifest.json`, `background`, `pageClassifier`, `contextHopper`) | Completed* | 빌드, 사용자 확인 | manifest `host_permissions`는 `https://arxiv.org/*`만. `content_scripts.matches`에 `https://api.openalex.org/*`가 있으나 용도 미확인 |
| Chat Panel UI (근거 표시, 계획 단계 표시, 근거 번호 배지·호버·이동, 인용 문헌 목록) | Completed* | 하네스(가짜 서버·합성 메시지)와 사용자 확인 | 인용 배지 파서는 `[T1E1]`·`[근거 T1E1]`·`[근거 T1E1, T1E3]` 형태를 받는다 |
| 인용한 문헌 카드 (D-7 최소 구현, PR #22) | Completed* | 사용자 확인 | Trail에 없는 인용 문헌을 태그·카드로 알리고 열어서 같은 Trail에 추가하게 안내한다. 사용자가 열기를 눌러야 하며 서버 전송은 없다. 점수·임계값 기반 상위 k 안내(D-7 본안)는 하지 않았다. `referredFrom`은 구현하지 않았다. 이 카드로 연 논문도 일반 방문과 같이 잠정 → 첫 질문 시 확정 규칙을 따른다 |
| 참고문헌 팝오버·링크 (OpenAlex 해소, 429 쿨다운) | Completed* | 가짜 fetch 단위 테스트, 사용자 확인 | HTML에 arXiv ID·DOI가 없으면 OpenAlex 제목 검색(외부 호출)에 의존. 키 없이 하루 약 100회 한도(KI-25) |
| 근거 위치로 페이지 이동 (`pageLocator`) | Completed* | 합성 arXiv HTML·가짜 브라우저 테스트, 사용자 확인 | id 없는 섹션(`sec-N`)은 본문 앞부분 일치로만 찾는다 |
| 대화 기록 로컬 저장·복원 | Completed* | 단위 테스트, 가짜 `chrome.storage` 하네스, 사용자 확인 | 메시지 200개·약 2 MB 상한. 단일 Trail 임시 형태. D-6의 `trails` store는 없다 |
| Trail 잠정/확정 멤버십 (D-6 일부, 2026-11-26) | Needs Verification | 순수 로직·세션 직렬화 단위 테스트 7건. 실제 사이드패널·탭 전환 확인 없음 | 논문을 열면 캐시·임베딩은 바로 저장하고 Trail 노드는 잠정으로 둔다. 그 논문에서 첫 질문을 보내면 확정하고, 질문 없이 다른 논문으로 옮기거나 패널을 닫으면 잠정 노드는 Trail에서 빠진다(캐시는 유지). 검색 범위는 확정 노드 + 현재 논문이다. 이력 패널·`trails` store·병합·`referredFrom`은 없다. 잠정 칩은 점선으로 표시 |
| 제3자 고지문 (`frontend/public/THIRD_PARTY_NOTICES.txt`) | Needs Verification | 빌드 산출물에 복사됨 | 모델 저작권 줄은 허브 표기를 근거로 한 표기이고 저작권자 본인 확인은 없다(KI-21). 수정본은 wip에만 있다 |
| README | In Progress | — | dev의 `README.md`는 0바이트(KI-15). 초안은 wip에 있고 사용자가 새 환경에서 절차를 시험해 확인했다(2026-11-23). dev 이관 대기 |

### 3.2 논문 파싱과 저장

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| arXiv HTML 파싱 (섹션, chunk, 참고문헌, 인용 위치, 표 chunk, 수식 한 번 추출) | Completed* | 합성 fixture, 실제 arXiv HTML 코퍼스 5~8편 파싱, 사용자 확인 | 신형 ID(`arxiv.org/html/{YYMM.NNNNN}`)만 지원. 파서 DOM 단위 테스트 없음(jsdom은 새 의존성이라 승인 대상). `p.ltx_p` 밖 인용은 `chunkId=null`(E3 코퍼스 인용 624건 중 9건). 목록 항목이 짧은 chunk로 쪼개진다(KI-37) |
| 메타데이터 저장 | In Progress | — | `title`만 저장한다. authors·date는 저장하지 않는다. 초록은 `Abstract` chunk로 저장된다 |
| IndexedDB 캐시(DB v4: `papers`, `refLinks`, `embeddings`), 식별자 인덱스, `PARSER_VERSION` 4 | Completed* (v3까지), v4 Needs Verification | 사용자 확인(v3까지). 이전 기록에 `fake-indexeddb` 업그레이드 확인이 있으나 재현 가능한 테스트는 저장소에서 찾지 못했다. v4(`embeddings` 스토어 추가) 업그레이드는 실제 브라우저에서 확인하지 않았다 | 논문 캐시 만료 정책 없음(자동 삭제는 사용자 데이터 삭제라 승인 대상). 이미 저장한 논문은 다시 열어야 재파싱된다 |
| 고아 캐시 정리 | Completed* | 판별 함수 단위 테스트, 시드 데이터 하네스 | — |

### 3.3 검색(클라이언트)

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| Retriever 인터페이스, BM25, Hybrid(RRF), 평가 지표 | Needs Verification | 합성 데이터·장난감 모델 테스트 | 재정렬 모델 구현 없음 |
| 토크나이저 (한글/영문 경계 분리) | Needs Verification | 단위 테스트 | 한국어만 쓴 질문은 BM25로 후보 0개. Dense가 필요 |
| 임베딩 (`multilingual-e5-small` q8, Web Worker, 논문 열 때 사전 임베딩, passage batch 1) | Completed* | Node·Chrome 하네스, 사용자 확인 | **임베딩이 batch 구성·런타임(Node 대 브라우저 WASM)에 따라 달라지고 chunk 한 글자 편집도 순위를 바꾼다(KI-27).** 모델 호출부 단위 테스트 없음 |
| 임베딩 영속화 (`PersistentEmbeddingStore`, IndexedDB `embeddings`, 2026-11-26) | Needs Verification | 메모리 백엔드로 저장소 로직·Dense 통합 단위 테스트 8건. IndexedDB 백엔드와 실제 확장은 확인하지 않음 | 키: 모델·dtype·접두어 + 모델 리비전(`LOCAL_EMBEDDING_REVISION`)·캐시 형식·batch 크기 + chunk 키·본문 지문. 하나라도 다르거나 손상된 레코드는 쓰지 않고 다시 계산한다. 현재 namespace가 아닌 레코드는 검색기 생성 때 정리한다(별도 커밋 0da99ed, 파생 데이터 삭제). **용량 상한·논문별 삭제·TTL 없음.** 저장 벡터는 float32이고 계산 환경이 다르면 같은 키라도 값이 조금 다를 수 있어 KI-27의 민감도가 영속화로 사라지지 않는다. 모델 파일을 바꾸면 리비전을 올려야 한다(수동) |
| 로컬 검색 (Dense 상위 5, 짧은 chunk 제외 D-20, 초록 chunk 선택 D-26) | Completed* | 단위 테스트, 사용자 확인 | 검색 범위는 임시로 `trailNodes` 전체(평평한 목록). 인사말에도 상위 5개가 서버로 간다(KI-17, 사용자가 직접 관리) |
| 검색 계획 적용 (검증, 순위 교대 병합, 다중 질의) | Needs Verification | 순수 로직 단위 테스트 14건, 하네스 | 서버 경유 지연 미측정(KI-26). 계획 실패 시 질문 그대로 top-5로 대체 |
| 근거 payload 구성 (`chatPayload`) | Completed | 단위 테스트 5건 | 한도 10건·8,000자. 승인된 전송 필드만 담는다 |

### 3.4 생성 서버와 연결

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| 서버 (`server/`): 익명 토큰, 대화 저장, SSE, 프롬프트, CORS, `.env` | Completed* | 서버 테스트 94건, README 절차로 확장과 연결 확인(사용자, 11-23) | 저장소는 메모리라 재시작 시 토큰·이력이 사라진다. 토큰 발급 제한·레이트 리밋 없음(KI-18) |
| API 클라이언트·SSE 파서·대화 상태 | Completed* | 하네스, 사용자 확인 | 서버 오류는 서버 fallback 없이 표시한다(D-1) |
| LLM 어댑터 `GENERATOR=openai` | Completed* | 가짜 OpenAI 호환 서버 테스트, 사용자가 실제 모델로 평가 호출 다수 | 평가 호출은 어댑터 내부 `_create`를 직접 호출했다. `stream()` 경로를 제공자로 통과한 증거는 기록되지 않았다(사용자의 종단 확인은 항목별 기록 없음) |
| 질의 계획기 `POST /v1/plan` | Needs Verification | 서버 단위 테스트, 실제 모델 평가(실험 M·X) | 서버 경유 지연 미측정, 제한 시간(서버 8초·클라이언트 10초)은 임시 값 |
| Decisions 하이브리드 계획기 (D-28) | PROPOSED | 서버 테스트 27건, 사용자 실행 평가 2회(KI-30) | 기본값 `PLANNER_MODE=generative`라 동작 불변. 검색 품질(recall) 미측정. 생성형 계획기보다 낫지 않으면 폐기 |
| Flex 서비스 등급 옵션 (D-29) | Needs Verification | 가짜 서버 테스트 7건 | 실제 지연·429 비율 미확인. 평가에만 쓴다 |
| 근거 기반 프롬프트 | In Progress | E3·KI-35·RQ2의 실제 모델 응답 평가 | 근거 밖 단정·오귀속은 드물지만 일부 문항에서 나온다(KI-35). 모델·채점자 한 종류, 소규모 |
| 근거 없는 직접 답변 프롬프트 (`no_retrieval`) | In Progress | 문구·구조 테스트 | 실제 모델이 "논문 근거 아님" 표시를 따르는지 미검증 |
| 이력 글자 예산 | Needs Verification | 단위·API 테스트 | 모델 컨텍스트 한도 대비 검증 없음 |
| 호스팅 분리 (`server/hosting/`) | PROPOSED | — | 로컬 서버 + cloudflared 터널. Cloudflare 퀵 터널은 SSE를 지원하지 않는다(KI-18). 확정 아님 |

### 3.5 계획(Planned)과 폐기

| 항목 | 상태 | 비고 |
|---|---|---|
| Trail 데이터 모델·`trails` store·이력 패널·"새 연결"·병합·`referredFrom` (D-6) | Planned | 임시/확정 멤버십만 구현(§3.1). DB v4는 임베딩 스토어가 사용했으므로 `trails` store는 v5가 된다 |
| Trail 밖 후보 안내의 점수·임계값·k (D-7 본안), 본문 첫 등장 인용 순서, DOI에서 arXiv ID 유도(KI-11) | Planned | 점수 산출 방식과 임계값은 OPEN |
| 평가 데이터셋 확대(사람이 검수한 질문·Gold), 기준선 비교 | Planned | 현재 E1·E3·RQ2는 소규모 탐색 평가 |
| `Reranker` 구현, 서버 영속 저장·삭제 API·토큰 남용 방지 | Planned | 재정렬 모델·후보 chunk 전송은 승인 대상 |
| FastAPI+LangGraph 서버, 전역 그래프·벡터 검색(FAISS, Kùzu, DuckDB), 서버 측 본문 수집 | Discarded | `backend/` 삭제(D-2) |

## 4. 결정

확정된 결정 D-1~D-29의 내용은 `docs/04_TECHNICAL_DECISIONS.md` §10이 기준이다. 아래는 아직 확정되지 않았거나 값이 임시인 것만 모은다.

| ID | 내용 | 상태 |
|---|---|---|
| D-7 | Trail 밖 인용 대상 안내의 점수·임계값·k | 방향 DECIDED, 세부 OPEN. 최소 구현만 있음 |
| D-17 | 이력 글자 예산 6000·턴 상한 20 | DECIDED, 임시 값 |
| D-20 | 짧은 chunk 제외 50자 | DECIDED, 임시 값 (KI-24, KI-37) |
| D-24 | 계획기 k 표, 제한 시간 | DECIDED, 임시 값 |
| D-26 | `scope: global`에 저장된 초록 chunk 첨부 | DECIDED(초록 전달 승인의 해석, 사용자 확인 필요) |
| D-28 | Decisions 하이브리드 계획기 | PROPOSED. 문턱 값 미튜닝 |
| 호스팅 | 로컬 서버 + 터널, `server/hosting/` | PROPOSED. 외부 확인 대상(KI-18) |
| 대화 이력 TTL·요약 압축 | 도입하지 않음 | OPEN |

## 5. Known Issues

| ID | 내용 | 상태 |
|---|---|---|
| KI-11 | OpenAlex 해소 결과가 `arxivId`를 채우지 않는다. DOI(`10.48550/arxiv.*`)에서 ID를 유도해야 한다 | Open (D-7 선행 조건) |
| KI-14 | 수식이 chunk 텍스트에 렌더링 글자와 LaTeX로 이중 추출되던 문제 | **수정 병합**(PR #23, `PARSER_VERSION` 4, 수식은 LaTeX 한 번). 수정 전 파서 기준 코퍼스 5편 chunk 519개 중 97개(18.7%)의 텍스트가 달라진다. 잔여: 파서 DOM 테스트 없음, 답변에 주는 영향 미측정, 저장된 논문은 재파싱 필요, E1·E3·RQ2 수치는 수정 전 텍스트 기준 |
| KI-15 | 추적되는 0바이트 `README.md` | Open (wip 초안, 절차는 사용자가 11-23 확인, dev 이관 대기) |
| KI-16 | 빌드 산출물에 쓰이지 않는 asyncify ORT wasm(약 27 MB) 포함, `sidepanel` 청크 약 620 kB | Open (빌드 설정 변경이라 별도 검토) |
| KI-17 | 검색 범위에 임계값이 없어 인사말에도 상위 5개가 서버로 간다. 점수로는 분리되지 않았다(실험 F) | Open (잡담 게이트는 사용자가 직접 관리) |
| KI-18 | 서버 저장소가 메모리, 토큰 발급·요청 크기·레이트 리밋 없음. 주소가 공개되면 누구나 토큰을 받아 LLM 비용을 쓸 수 있다. Cloudflare 퀵 터널은 SSE 미지원·주소 변경·가동 보장 없음 | Open (호스팅·보존 정책과 함께 결정, 사용자 외부 확인 대상) |
| KI-19 | 프롬프트 효과 검증이 제한적이다(문항 48·12개, 채점자 한 종류). `no_retrieval` 직접 답변과 저자 의도 단정 금지 준수는 평가하지 않았다 | Open |
| KI-20 | `localSearch.ts`가 최상위 `onnxruntime-web` 1.31.1을 쓰고 Transformers.js는 중첩된 1.31.0-dev를 쓴다 | Open (하네스에서는 동작) |
| KI-21 | 모델 MIT 고지문의 저작권자가 허브에 표기되어 있지 않다. 고지문 표기는 사용자가 정했고 저작권자 확인은 없다 | Open (수정본은 wip) |
| KI-22 | `types/index.ts`의 `TrailSession`·`TrailNode`가 미사용 | Open (삭제는 승인 대상) |
| KI-24 | 제목형 짧은 chunk가 그림·표 안 `p.ltx_p`일 가능성(DOM 미확인) | 완화(D-20) |
| KI-25 | 실패한 OpenAlex 조회가 캐시되지 않는다 | 완화(D-21 쿨다운) |
| KI-26 | 계획 단계의 평가는 `gpt-6-luna` 한 모델·프롬프트 보강에 쓴 질문 세트로만 깨끗하다. 서버 경유 지연 미측정, 제한 시간·k 표는 임시 | Open |
| KI-27 | **임베딩 순위의 민감도.** batch 구성, 런타임(Node 대 WASM), chunk 한 글자 편집이 모두 5위 안팎 순위를 바꾼다. 제품 passage batch는 1로 바꿨으나 런타임 차이는 남는다 | Open. 방법 간 1~2문항 차이는 효과로 해석하지 않는다. E1은 batch 16 Node 하네스라 범위로 인용 |
| KI-28 | 계획기가 자기완결적 단일 질문을 바꿔 써서 recall이 낮아질 수 있다(Qasper −.024~−.070) | Open (원인은 가설) |
| KI-29 | 계획 없이 질문 그대로 검색하는 대체 경로에서 일반 질문이 근거 부족 표시 없이 답해진 사례 1건 | Open (1건 관찰) |
| KI-30 | Decisions 하이브리드 평가: action 134/135, scope .924, 지연 중앙값 .265초. 단일 recall은 fixed-5와 같다 | Open (단일 실행, 합성 쌍) |
| KI-31 | 참고문헌 "[N]" 표시를 인쇄 번호(`label`) 우선으로 고쳤으나 목록 위치가 인쇄 번호와 달랐던 원인은 확인하지 못했다 | Open |
| KI-32 | 표 chunk 추가(PR #19). 표 chunk가 다른 질문의 상위 근거를 흐리는 정도는 미확인 | Open |
| KI-33 | 임베딩을 Web Worker로 옮겼다(PR #19). 실제 사이드패널의 Worker 로드·`vite dev` 경로·실제 PC 속도는 항목별 기록이 없다 | 사용자 확인 포함 여부 미상 |
| KI-34 | 짧은 chunk가 질문 어휘를 갖지 않으면 순위가 낮다. 제목 접두는 질문 원문 검색에서 recall +.055이나 E1에서는 구분되지 않았다 | Open (제품 미적용) |
| KI-35 | 답변이 다른 논문의 내용을 현재 논문이나 다른 논문의 것으로 서술하는 사례(E3 개별 점검 3건) | Open. 프롬프트 변형 V1은 채택 기준 미충족으로 적용하지 않았다. 현재 논문 표시·논문 제목 전송은 전송 범위·API 계약 변경이라 승인 대상 |
| KI-36 | 인용 대상 논문 안 질의 상위 5개에 부록 chunk가 많다. 부록 감점은 Qasper에 부록이 없어 독립 검증 불가 | 메모(사용자 결정) |
| KI-37 | 목록·열거형 내용이 항목별 짧은 chunk로 쪼개지고 D-20과 겹쳐 순위가 밀린다(E1, 5문항·5편) | Open (연속 목록 항목 묶기는 후보, 요청 전 미착수) |
| KI-38 | 서버 테스트 출력의 `Event loop is closed` 잡음. `tests/test_openai_generator.py`에서 만든 OpenAI AsyncClient를 닫지 않아 GC 때 나온다(94건은 통과) | Open (수정은 `addAsyncCleanup(client.close)`, 미적용) |
| KI-39 | 영속 임베딩과 Trail 잠정/확정(2026-11-26)은 실제 확장에서 확인하지 않았다: v3 → v4 업그레이드, 사이드패널을 닫았다 열었을 때 벡터 재사용, 잠정 노드가 빠지는 시점, 점선 칩 표시 | Open (사용자 확인 필요) |
| KI-40 | 임베딩 영속 저장소에 용량 상한·논문별 정리가 없다. 논문당 약 150 KB 추정(384차원 float32, 논문당 약 100개 chunk 가정, 측정 아님) | Open (정책은 승인 대상) |

해결됨: KI-1, 2, 3, 4(제한적), 5, 6, 7, 8(제한적), 9, 10, 12, 13, 23.

## 6. 실험 요약

모두 소규모 탐색이며 제품 성능 주장에 쓰지 않는다. 조건·수치·한계 전문은 Claude 프로젝트의 `claude/05a`~`05d` 로그와 저장소 `claude/wip`의 `experiments/` 문서에 있다.

| ID | 주제 | 결론 한 줄 | 전문 |
|---|---|---|---|
| A | 논문 1편 검색기 비교(질문 21×3) | Dense ≥ BM25, Hybrid는 Dense보다 낫지 않음, 한국어 질문은 BM25 0건·Dense R@5 .86 | 05a |
| B | 모델 파일 검증 | SHA-256 일치, q8 대 fp32 코사인 ≥ .994(n=8) | 05a |
| C | 확장 로드(합성) | 점수가 0.71~0.78에 몰려 절대 임계값으로 무관 질문을 가르기 어렵다 | 05a |
| D~E | 서버 e2e(스텁), 고아 캐시 정리 | 요청 본문이 승인 필드뿐, 401→재발급 동작 | 05a |
| F | 잡담 게이트 | 인사·잡담이 관련 질문과 점수가 겹쳐 분리되지 않음 | 05a |
| G | 질문 유형 판별 | centroid .855·kNN .726(n=62, AI 작성) | 05a |
| H | Qasper 동적 k | Adaptive-k가 고정 k보다 낫지 않음(미적용) | 05a |
| I | 복합 질문 분해 | 작은 K에서만 joint 적중 개선 | 05a |
| J | 한국어 대 영어 질의(n=30) | K=5 recall .600으로 같음 → 번역 단계 없음(D-27) | 05a |
| K~N | 계획기 평가 | 행동 134/135(M), 질의 재작성은 recall을 올리지 못함(N, planner−fixed-5 −.070). 1차(Groq)는 레이트 리밋 오염으로 미인용 | 05a, 05c |
| O | 제목 접두·이웃 확장 | 제목 접두 K=5 +.055, 이웃 확장 이득 없음. 제품 미적용 | 05a |
| P~S | E3 코퍼스 8편·48문항, 기준선, 제품 경로 측정 | B 주 조건. 방법 간 차이는 모두 비유의. batch 1 chunk당 309~320 ms | 05c |
| T~U | E3 답변 321건 | 인용 유효성 1.00. B가 높은 층(S2a·S2b)은 A의 Gold 적중이 구조상 0인 것과 같은 모양. 비교 비유의(최소 p=.125) | 05c |
| V | C1 진단 | 병목은 논문 라우팅이 아니라 한 논문 안 chunk 매칭 | 05d |
| W | KI-35 프롬프트 변형 | V1 미채택(P 악화 없음 규칙 미충족) | 05d, KI35_RESULT |
| X | RQ2 인용 맥락(12문항) | 인용 대상 논문 요점 Pb: A0 .04, A .14, B(초록) .75, C(검색) .33, CO(오라클) .92 | 05d, RQ2_RESULT |
| Y | C'' 검증과 실현 가능성 | Qasper에서 제목+질문 질의가 Recall@5를 .582→.315로 낮춤. C 계열 튜닝 종료 | RQ2_C2_RESULT, RQ2_C_FEASIBILITY |
| Z | E1 청킹 비교(27문항, B=3,000자) | 제품 chunker 20/27, 400자 11/27, 600자 15/27, 제목 접두 21/27. S−F400 +.333, S−F600 +.185(p=.125). 목록형은 약함(KI-37) | E1_RESULT |
| AA | 수식 표현(LaTeX 대 렌더링 글자) | 구분되지 않음(p=.134) → LaTeX 유지. 한 글자 편집이 순위를 바꾼 사례(KI-27) | MATH_REPR_RESULT |

## 7. 브랜치와 dev 미반영 항목

| 브랜치 | 역할 | 상태 |
|---|---|---|
| `main` | 최종본만 관리 | 빈 Initial Commit(1154993). 병합은 승인 항목 |
| `progressed` | 사용자의 개발 과정 | 37e8c39 (이력 재작성 후. 이전 해시 c65bc48 등은 더 이상 이 브랜치에 없다) |
| `claude/dev` | Claude 작업 브랜치, 병합 판단선 | progressed 위에 구현 현황 표, 임베딩 영속화, Trail 잠정/확정, 이전 임베딩 정리 커밋이 있다(PR #25) |
| `claude/wip` | 시도·실험 브랜치(PR 대상 아님, `--force-with-lease` 사전 승인) | 5a1395e |
| `experiment/api-test` | 보류 | — |

wip에만 있고 dev에 없는 것: KI-35 도구·결과, C1 진단, RQ2 전체와 C'' 도구·결과, E1 전체(`experiments/e1-chunking/`), 수식 표현 비교, README 초안, 모델 고지문 수정. wip의 `LICENSE`(내용은 라이선스가 아니라 고지 항목)는 사용자 요청으로 wip에서 삭제했다(2026-11-23, 별도 커밋). 프로젝트 라이선스는 아직 정하지 않았다. 논문 본문은 어느 브랜치에도 커밋하지 않는다(논문별 라이선스).

## 8. 승인·확인 대기

| 항목 | 담당 | 비고 |
|---|---|---|
| 프로젝트 라이선스 | 사용자 | README에는 "아직 정하지 않았다"로 적었다. 학교·사업단 규정에 따른다 |
| 교수 확인: AI 사용 규정, AI 보조 커밋의 평가 반영, `main` 결합 방식, 평가 기준 | 사용자 | 외부 확인 |
| 호스팅·보존·로그 정책, LLM 비용·한도 (KI-18) | 사용자 | 외부 확인, 승인 항목 |
| 모델 저작권자 확인 (KI-21) | 사용자 | 허브 토론 문의 초안 전달, 발송 여부 미확인 |
| 파서 테스트용 `vitest`·`jsdom`, 재정렬 모델, 재정렬 API용 후보 chunk 전송 | 사용자 승인 | 새 의존성·전송 범위 |
| D-28(Decisions 하이브리드) 채택·폐기 | 사용자 | 평가에서 생성형보다 낫지 않으면 폐기 |
| C 계열(인용 맥락) 제품 적용, 새 문항 세트, C''' | 사용자 결정 | 이번 연구에서 마감, 향후 연구 |
| 이전 구현 현황 기록(`docs/experiments/05_IMPLEMENTATION_STATUS_archive_2026-11-16.md`) 제거 | 사용자 승인 완료, 실행 완료 | progressed·dev 이력에서 제거(force push). `refs/pull/*`에는 남아 있어 완전 제거는 GitHub Support 요청이 필요하다 |
| 보고서(논문 형식 결과보고서, 사업단 요약 보고서) | 사용자가 직접 작성 | 이 문서와 PR이 자료다 |

## 9. 다음 작업

제출 마감은 2026-11-29다.

1. wip → dev 도구 PR: KI-35·C1·RQ2·C''·E1·수식 표현 도구와 결과 문서, 모델 고지문, README(LICENSE 제외). PR 본문에 "합성·탐색 데이터, 소규모, Node 하네스, 제품 성능 주장 아님"을 적는다.
2. README·`server/hosting/README.md`에 로컬 경로(`127.0.0.1:8000`)와 퀵 터널의 SSE 제약을 반영하고 README의 구현 현황 문구를 이 문서로 바꾼다.
3. `docs/00` §3.2의 문제 정의를 제품 서술(Trail-in-oracle + 명시적 열기 흐름)에 맞게 정정한다.
4. 선택: KI-38 테스트 정리, KI-37 목록 chunk 묶기, 수정 파서로 E1 재측정.

## 10. 최근 변경

- 2026-11-26: chunk 임베딩 IndexedDB 영속화(DB v4)와 Trail 잠정/확정 멤버십을 `claude/dev`에 구현했다(사용자 요청: 방문만 한 논문은 첫 질문 전까지 잠정, 영속화). 단위 테스트는 순수 로직과 메모리 백엔드뿐이고 실제 확장 확인은 없다(KI-39). 가정: 방문 논문의 파싱 결과·임베딩 캐시는 즉시 저장, 논문 캐시 자동 삭제(TTL)는 하지 않음, 질문 없이 다른 논문으로 옮기면 잠정 노드 제거. 서버 전송 범위·API·manifest·의존성 변경 없음.
- 2026-11-23: 이 문서를 표 중심으로 바꿔 저장소에 둔다(`docs/05_IMPLEMENTATION_STATUS.md`). 이전 장문판은 Claude 프로젝트에서만 관리했고 실험별 상세는 프로젝트의 `claude/05a`~`05d`와 wip의 `experiments/` 문서에 있다. `docs/experiments/05_IMPLEMENTATION_STATUS_archive_2026-11-16.md`는 progressed·dev의 git 이력에서 제거했다(사용자 승인, 2026-11-23, force push. 이 때문에 progressed와 dev의 해시가 바뀌었다). 이전 커밋은 병합된 PR의 `refs/pull/*`로 GitHub에 남아 있어 해시를 알면 내려받을 수 있다. KI-38 신설. PR #22(인용 문헌 카드)·PR #23(KI-14 수정) 병합을 반영했다.
