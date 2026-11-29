# Implementation Status

프로젝트의 **현재** 구현 상태를 표로 관리합니다. 실제 코드와 테스트 결과가 기준이며, 확인되지 않은 기능은 완료로 표시하지 않습니다. 문서와 코드가 어긋나면 코드를 기준으로 고칩니다. 결정의 기준은 `docs/04_TECHNICAL_DECISIONS.md` §10, 연구 질문과 평가는 `docs/03`입니다. 세부 구현 내역과 설계 근거는 PR 본문에 둡니다.

## 1. 기준점과 검증

| 항목 | 값 |
|---|---|
| 코드 기준점 | `progressed`. 새 작업은 `claude/dev`를 `progressed`에 맞추고 `claude/wip`를 그 끝에서 시작합니다(`CLAUDE.md`) |
| `claude/wip` | 모든 작업의 시작점. 완성한 변경만 dev로 옮기며, 옮긴 직후에는 dev와 같은 트리입니다(§7) |
| 확장(`extension/`) | `npm test` 220건 통과, `npm run build` 통과, `tsc --noEmit` 오류 0건 (Node 22) |
| 서버 | `unittest` 94건 통과 (Python 3.13). Python 3.10·3.11은 이전 코드 기준으로 실행했고 이번 코드로는 실행하지 않았습니다 |
| 요구 버전 | Node 22.12+ (vite 8.3.6 engines), Python 3.10+ (3.9는 import에서 실패). 실행해 본 것은 Python 3.10·3.11·3.13이고 3.12는 실행하지 않았습니다. 서버 의존성은 `>=`로 고정하지 않았습니다 |
| 테스트 공백 | 파서(DOM)·IndexedDB·Svelte UI는 자동 테스트가 없습니다(저장소 로직은 메모리 백엔드로만 단위 테스트). IndexedDB 업그레이드·삭제 루프, chatStore 저장·복원, Trail 메뉴(목록·이동·기간별 삭제·ripple)는 저장소에 두지 않은 임시 하네스를 헤드리스 Chrome(일반 페이지, 확장 사이드패널 아님)에서 실행해 한 번 확인했습니다(KI-39). 합성 데이터와 저장한 arXiv HTML의 헤드리스 Chrome 실행으로 확인한 부분이 많습니다 |
| 사용자 확인 | 사용자가 사이드패널에서 확장의 모든 기능을 확인했다고 보고했습니다. **항목별 기록은 없습니다.** README 설치·실행 절차는 사용자가 새 환경(Python 3.13 Windows)에서 직접 시험해 동작을 확인했습니다. 어느 항목을 어떤 논문으로 봤는지는 기록되지 않았습니다 |
| 실제 LLM | 이 환경에서는 호출할 수 없습니다. 실제 모델(`gpt-6-luna`) 호출은 모두 사용자가 실행했습니다(스모크 5건, E3 답변 321건, KI-35 312건, RQ2 177건, 계획기 평가) |
| 제품 성능 주장 | 하지 않습니다. 아래 실험은 모두 소규모 탐색 평가이고 작성자가 같은 합성·미검수 라벨을 쓴 것이 많습니다 |

## 2. 상태 정의

| 상태 | 뜻 |
|---|---|
| Completed | 구현 및 검증 완료 |
| Completed* | 구현됨. 자동 테스트와 함께 **사용자가 직접 확인했다고 보고**했으나 항목별 기록은 없습니다 |
| In Progress | 구현 진행 중 |
| Planned | 구현 예정 |
| Blocked | 외부 의존성 또는 미해결 문제로 진행 불가 |
| Needs Verification | 코드는 있으나 실행·테스트로 충분히 검증되지 않음 |
| PROPOSED | 제안 상태. 확정하지 않았습니다 |
| Discarded | 폐기 |

## 3. 구현 현황

### 3.1 브라우저 확장

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| 기본 구조, 현재 페이지 접근 (`manifest.json`, `background`, `pageClassifier`, `contextHopper`) | Completed* | 빌드, 사용자 확인 | manifest `host_permissions`는 `https://arxiv.org/*`만. `content_scripts.matches`에 `https://api.openalex.org/*`가 있으나 용도 미확인 |
| Chat Panel UI (근거 표시, 계획 단계 표시, 근거 번호 배지·호버·이동, 인용 문헌 목록) | Completed* | 하네스(가짜 서버·합성 메시지)와 사용자 확인 | 인용 배지 파서는 `[T1E1]`·`[근거 T1E1]`·`[근거 T1E1, T1E3]` 형태를 받습니다 |
| 인용한 문헌 카드 (D-7 최소 구현) | Completed* | 사용자 확인 | Trail에 없는 인용 문헌을 태그·카드로 알리고 열어서 같은 Trail에 추가하게 안내합니다. 사용자가 열기를 눌러야 하며 서버 전송은 없습니다. 점수·임계값 기반 상위 k 안내(D-7 본안)는 하지 않았습니다. `referredFrom`은 구현하지 않았습니다. 이 카드로 연 논문도 일반 방문과 같이 잠정 → 첫 질문 시 확정 규칙을 따릅니다 |
| 참고문헌 팝오버·링크 (OpenAlex 해소, 429 쿨다운) | Completed* | 가짜 fetch 단위 테스트, 사용자 확인 | HTML에 arXiv ID·DOI가 없으면 OpenAlex 제목 검색(외부 호출)에 의존. 키 없이 하루 약 100회 한도(KI-25) |
| 근거 위치로 페이지 이동 (`pageLocator`) | Completed* | 합성 arXiv HTML·가짜 브라우저 테스트, 사용자 확인 | id 없는 섹션(`sec-N`)은 본문 앞부분 일치로만 찾습니다 |
| 탭 파서 주입 (`contextHopper`) | Needs Verification | 가짜 `chrome.scripting` 단위 테스트 8건. 임시 확장(합성 arXiv HTML, 로컬 서버)을 헤드리스 Chrome에 올려 파서 없음 → 파일 주입 → 파싱 성공, 이미 주입된 탭에 다시 주입해도 성공을 확인했습니다. 실제 arxiv.org 탭과 이 확장의 사이드패널에서는 확인하지 않았습니다(KI-39) | 확장을 다시 빌드·로드하기 전에 열려 있던 논문 탭에는 content script가 없어 파서가 없습니다. 예전에는 "DOM 파싱 결과가 비어 있습니다"만 보이고 새로고침이 필요했습니다. 지금은 파서를 탭에 직접 넣고 다시 실행하며(manifest의 content script 파일을 사용, 등록이 비동기인 개발 서버 로더를 위해 짧게 재시도), 그래도 없을 때만 새로고침을 안내합니다. 오류 문구는 파서 없음·실행 권한 없음·파싱 결과 비어 있음으로 나눴습니다. manifest 권한 변경 없음 |
| 대화 기록 로컬 저장·복원 (IndexedDB `trails` store, D-6 일부) | Needs Verification | 단위 테스트 14건(메모리 백엔드). 헤드리스 Chrome의 실제 IndexedDB·실제 chatStore에서 업그레이드(v3·v4 → v5), 레코드 저장·복원·삭제, 예전 세션 이관, New Trail 흐름을 확인했습니다. 확장 사이드패널에서는 확인하지 않았습니다. 이전 방식(`chrome.storage`)에는 사용자 확인이 있었으나 저장소가 바뀌어 승계하지 않습니다 | Trail 하나(확정 노드 + 대화)가 레코드 하나이고 id는 서버 대화 키와 같습니다. 마지막으로 갱신된 레코드가 지금 Trail입니다. 메시지 200개·약 2 MB 상한(레코드당). "New Trail"은 이전 Trail을 지우지 않고 이력으로 남기며 새 Trail은 빈 레코드로 저장합니다(이게 없으면 다시 열 때 이전 Trail이 되살아납니다. 비어 있던 Trail은 지웁니다). 예전 단일 세션(`chrome.storage.local`)은 저장소가 비어 있을 때 한 번 옮기고, 저장에 성공한 뒤에만 지웁니다. **이력 목록·이동·기간별 수동 삭제는 Trail 메뉴 항목에 있습니다. 오래된 Trail 자동 삭제·보존 한도는 없습니다(KI-41).** "New Trail" 때 생성 중이던 답변은 이전 Trail 레코드에 들어가지 않습니다. 가장 최근 레코드가 손상되면 지금 Trail은 없는 것으로 시작합니다 |
| Trail 메뉴 (more_vert + popover, 이전 Trail로 이동, 기간별 기록 삭제, D-6 일부) | Needs Verification | 단위 테스트(요약·`listPrevious`·`load`·`switchTo`·질문한 Trail의 이력 보존·`countSince`/`deleteSince`·기간 계산·상대 시간 표기). 헤드리스 Chrome(일반 페이지, 시드 데이터, 가짜 `chrome.storage`)에서 목록 8개 최근순, 현재·빈·손상 레코드 제외, 질문한 Trail에서의 이동과 이력 보존, 설정 화면(뒤로가기 \| 기록 삭제, 기간 칩, 기본 지난 1시간), 기간별 대상 수(1시간 2·24시간 3·7일 6·전체 13), 24시간·전체 삭제, 전체 삭제의 확인 단계(확인 전에는 지우지 않음, 취소, 기간 변경 시 해제, 확인 뒤 삭제), 삭제 뒤 빈 레코드가 가장 최근이 되는 것, 뒤로가기 목록 갱신, 원형 ripple을 확인했습니다. 확장 사이드패널에서는 확인하지 않았습니다(KI-39) | 헤더의 "New Trail" 버튼을 원형 ripple이 있는 more_vert 버튼으로 바꿨습니다. popover는 이전 Trail 상위 8개(현재 Trail 제외, 최근 대화순; 제목은 첫 질문, 논문 수·상대 시간), 아래에 "새로운 트레일 시작하기"(글자색 없음)와 "설정"을 담습니다. **이동: 지금 Trail에 질문이 있어도, 답변 생성 중이어도 이전 Trail로 옮길 수 있습니다**. 지금 Trail은 마지막 상태로 이력에 남고(질문·확정 논문이 없던 빈 Trail은 지웁니다) 옮긴 Trail의 확정 노드 + 지금 읽는 논문(잠정)이 활성이 되며 대화는 그 Trail의 conversationId로 이어집니다. 생성 중이던 답변은 이전 Trail 레코드에 들어가지 않습니다. 그 사이 캐시 TTL로 사라진 논문은 안내 메시지에 표시합니다. **기록 삭제**: 설정을 누르면 popover가 "뒤로가기 \| 기록 삭제" 화면으로 바뀝니다. 기간(전체 / 지난 1시간(기본) / 지난 24시간 / 지난 7일)을 고르고 삭제합니다. **가정: 기간 기준은 Trail의 마지막 갱신 시각(`updatedAt`)입니다.** 삭제 전에 지워질 Trail 수(질문이나 확정 논문이 있는 것)와 지금 Trail 포함 여부를 보여 줍니다. 지금 Trail이 대상이면 대화를 비우고 새로 시작합니다. 지우는 것은 로컬 Trail 기록뿐이며 논문 캐시·임베딩과 서버에 이미 전송된 대화 이력은 그대로입니다(화면에도 적었습니다). **"전체"는 삭제를 누르면 지울 Trail 수를 보여 주고 한 번 더 확인합니다**(취소가 기본 포커스, 기간을 바꾸거나 화면을 떠나면 해제). 나머지 기간은 삭제 버튼 한 번으로 실행됩니다. 접근성은 aria 속성, 방향키·Home·End, Esc 포커스 복귀, `prefers-reduced-motion`을 반영했습니다 |
| Trail 잠정/확정 멤버십 (D-6 일부) | Needs Verification | 순수 로직·세션 직렬화 단위 테스트 8건. 실제 사이드패널·탭 전환 확인 없음 | 논문을 열면 캐시·임베딩은 바로 저장하고 Trail 노드는 잠정으로 둡니다. 그 논문에서 첫 질문을 보내면 확정하고, 질문 없이 다른 논문으로 옮기거나 패널을 닫으면 잠정 노드는 Trail에서 빠집니다(캐시는 유지). 검색 범위는 확정 노드 + 현재 논문입니다. `referredFrom`과 이미 확정된 논문을 열 때의 이전 Trail 불러오기 묻기는 없습니다(`trails` store와 Trail 메뉴는 위·아래 항목). 저장하는 노드는 확정된 것뿐입니다. 잠정 칩은 점선으로 표시. "New Trail"은 지금 읽는 논문을 잠정 노드로 남깁니다(이전에는 비워서 다음 질문이 빈 Trail을 검색했습니다). 답변 생성 중 "New Trail"을 눌러도 이전 질문의 종료 처리가 새 대화의 상태·turn을 덮어쓰지 않습니다. 스토어 자체는 Node에서 실행할 수 없어 사이드패널 동작은 미확인 |
| 제3자 고지문 (`extension/public/THIRD_PARTY_NOTICES.txt`) | Needs Verification | 빌드 산출물에 복사됨. 소스맵으로 번들 포함 패키지(svelte, clsx, idb, `@huggingface/transformers`, onnxruntime-web)를 확인해 각 라이선스 전문을 담았습니다 | `@huggingface/jinja`·`tokenizers`의 번들 포함 여부는 확인하지 못해 "포함될 수 있음"으로 적었습니다. 모델 저작권 줄은 허브 모델 카드의 인용 정보를 근거로 한 표기이고 저작권자 본인 확인은 없습니다(KI-21) |
| 전송 범위 안내 (환영 메시지 끝 ? 아이콘, 호버로 안내문 표시) | Needs Verification | tsc·빌드·단위 테스트 통과. 헤드리스 Chrome에서 `MessageList`만 따로 렌더링해 아이콘 위치와 호버 안내 표시를 확인했습니다 | 실제 사이드패널과 좁은 폭에서의 배치는 확인하지 않았습니다. 안내문은 저장하지 않고 화면에서 붙입니다(`disclosure.ts`) |
| README | Completed* | 사용자가 새 환경에서 절차를 시험해 동작 확인(Python 3.13 Windows) | TTL·Trail 멤버십 문단은 사용자 확인 전 |

### 3.2 논문 파싱과 저장

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| arXiv HTML 파싱 (섹션, chunk, 참고문헌, 인용 위치, 표 chunk, 수식 한 번 추출) | Completed* | 합성 fixture, 실제 arXiv HTML 코퍼스 5–8편 파싱, 사용자 확인 | 신형 ID(`arxiv.org/html/{YYMM.NNNNN}`)만 지원. 파서 DOM 단위 테스트 없음(jsdom은 새 의존성이라 승인 대상). `p.ltx_p` 밖 인용은 `chunkId=null`(E3 코퍼스 인용 624건 중 9건). 목록 항목이 짧은 chunk로 쪼개집니다(KI-37) |
| 메타데이터 저장 | In Progress | — | `title`만 저장합니다. authors·date는 저장하지 않습니다. 초록은 `Abstract` chunk로 저장됩니다 |
| IndexedDB 캐시(DB v5: `papers`, `refLinks`, `embeddings`, `trails`), 식별자 인덱스, `PARSER_VERSION` 4 | Completed* (v3까지), v4·v5 Needs Verification | 사용자 확인(v3까지). v3·v4 → v5 업그레이드(기존 논문·식별자 인덱스·refLinks·임베딩 보존, `trails` 생성)와 TTL 삭제 루프, 임베딩 백엔드를 헤드리스 Chrome에서 확인했습니다(일반 페이지·시드 데이터, 확장 사이드패널 아님). 저장소에는 재현 스크립트를 두지 않았습니다 | 논문 캐시 TTL: 마지막 방문(`lastVisitedAt`, 없으면 `parsedAt`) 뒤 30일(임시 값)이 지난 논문과 그 임베딩을 사이드패널 시작 5초 뒤 한 번 지웁니다. 현재 Trail·읽는 중인 논문, 방문 시각 불명 레코드, `refLinks`는 제외. 판정 함수는 단위 테스트, 삭제 루프는 헤드리스 Chrome에서 시드 데이터(만료 1·보호 1·최근 1)로 한 번 확인했습니다. 이미 저장한 논문은 다시 열어야 재파싱됩니다. **오래된 Trail 레코드에 있는 논문도 만료되면 지워집니다**(보호는 현재 Trail과 읽는 중인 논문뿐). Trail 메뉴로 이전 Trail을 열 때 사라진 논문은 안내 메시지에 표시되고 다시 열어야 합니다 |
| 고아 캐시 정리 | Completed* | 판별 함수 단위 테스트, 시드 데이터 하네스 | — |

### 3.3 검색(클라이언트)

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| Retriever 인터페이스, BM25, Hybrid(RRF), 평가 지표 | Needs Verification | 합성 데이터·장난감 모델 테스트 | 재정렬 모델 구현 없음 |
| 토크나이저 (한글/영문 경계 분리) | Needs Verification | 단위 테스트 | 한국어만 쓴 질문은 BM25로 후보 0개. Dense가 필요 |
| 임베딩 (`multilingual-e5-small` q8, Web Worker, 논문 열 때 사전 임베딩, passage batch 1) | Completed* | Node·Chrome 하네스, 사용자 확인 | **임베딩이 batch 구성·런타임(Node 대 브라우저 WASM)에 따라 달라지고 chunk 한 글자 편집도 순위를 바꿉니다(KI-27). q8 양자화가 그 원인인지는 확인하지 않았습니다.** 모델 호출부 단위 테스트 없음 |
| 임베딩 영속화 (`PersistentEmbeddingStore`, IndexedDB `embeddings`) | Needs Verification | 메모리 백엔드로 저장소 로직·Dense 통합 단위 테스트 8건. IndexedDB 백엔드(put/get/다른 namespace 정리)는 헤드리스 Chrome에서 확인했으나 실제 확장·실제 모델 벡터로는 확인하지 않음 | 키: 모델·dtype·접두어 + 모델 리비전(`LOCAL_EMBEDDING_REVISION`)·캐시 형식·batch 크기 + chunk 키·본문 지문. 하나라도 다르거나 손상된 레코드는 쓰지 않고 다시 계산합니다. 현재 namespace가 아닌 레코드는 검색기 생성 때 정리합니다(별도 커밋 b6a1c56, 파생 데이터 삭제). **용량 상한 없음.** 논문 TTL로 논문을 지울 때 그 논문의 임베딩도 함께 지웁니다. 저장 벡터는 float32이고 계산 환경이 다르면 같은 키라도 값이 조금 다를 수 있어 KI-27의 민감도가 영속화로 사라지지 않습니다. 모델 파일을 바꾸면 리비전을 올려야 합니다(수동) |
| 로컬 검색 (Dense 상위 5, 짧은 chunk 제외 D-20, 초록 chunk 선택 D-26) | Completed* | 단위 테스트, 사용자 확인 | 검색 범위는 임시로 `trailNodes` 전체(평평한 목록). 인사말에도 상위 5개가 서버로 갑니다(KI-17, 사용자가 직접 관리) |
| 검색 계획 적용 (검증, 순위 교대 병합, 다중 질의) | Needs Verification | 순수 로직 단위 테스트 14건, 하네스 | 서버 경유 지연 미측정(KI-26). 계획 실패 시 질문 그대로 top-5로 대체 |
| 근거 payload 구성 (`chatPayload`) | Completed | 단위 테스트 5건 | 한도 10건·8,000자. 승인된 전송 필드만 담습니다 |

### 3.4 생성 서버와 연결

| 항목 | 상태 | 검증 근거 | 한계 |
|---|---|---|---|
| 서버 (`server/`): 익명 토큰, 대화 저장, SSE, 프롬프트, CORS, `.env` | Completed* | 서버 테스트 94건, README 절차로 확장과 연결 확인(사용자) | 저장소는 메모리라 재시작 시 토큰·이력이 사라집니다. 토큰 발급 제한·레이트 리밋 없음(KI-18) |
| API 클라이언트·SSE 파서·대화 상태 | Completed* | 하네스, 사용자 확인 | 서버 오류는 서버 fallback 없이 표시합니다(D-1) |
| LLM 어댑터 `GENERATOR=openai` | Completed* | 가짜 OpenAI 호환 서버 테스트, 사용자가 실제 모델로 평가 호출 다수 | 평가 호출은 어댑터 내부 `_create`를 직접 호출했습니다. `stream()` 경로를 제공자로 통과한 증거는 기록되지 않았습니다(사용자의 종단 확인은 항목별 기록 없음) |
| 질의 계획기 `POST /v1/plan` | Needs Verification | 서버 단위 테스트, 실제 모델 평가(실험 M·X) | 서버 경유 지연 미측정, 제한 시간(서버 8초·클라이언트 10초)은 임시 값 |
| Decisions 하이브리드 계획기 (D-28) | PROPOSED | 서버 테스트 27건, 사용자 실행 평가 2회(KI-30) | 기본값 `PLANNER_MODE=generative`라 동작 불변. 검색 품질(recall) 미측정. 생성형 계획기보다 낫지 않으면 폐기 |
| Flex 서비스 등급 옵션 (D-29) | Needs Verification | 가짜 서버 테스트 7건 | 실제 지연·429 비율 미확인. 평가에만 씁니다 |
| 근거 기반 프롬프트 | In Progress | E3·KI-35·RQ2의 실제 모델 응답 평가 | 근거 밖 단정·오귀속은 드물지만 일부 문항에서 나옵니다(KI-35). 모델·채점자 한 종류, 소규모 |
| 근거 없는 직접 답변 프롬프트 (`no_retrieval`) | In Progress | 문구·구조 테스트 | 실제 모델이 "논문 근거 아님" 표시를 따르는지 미검증 |
| 이력 글자 예산 | Needs Verification | 단위·API 테스트 | 모델 컨텍스트 한도 대비 검증 없음 |
| 호스팅 분리 (`server/hosting/`) | PROPOSED | — | 로컬 서버 + cloudflared 터널. Cloudflare 퀵 터널은 SSE를 지원하지 않습니다(KI-18). 확정 아님 |

### 3.5 계획(Planned)과 폐기

| 항목 | 상태 | 비고 |
|---|---|---|
| 이미 확정된 논문을 열 때 이전 Trail 불러오기 묻기·`referredFrom`·이력 자동 삭제와 보존 한도 (D-6 잔여) | Planned | 잠정/확정 멤버십, `trails` store, Trail 메뉴(이전 Trail 8개 목록·이동·기간별 수동 삭제)는 구현(§3.1). 자동 삭제·보존 한도는 정책이 먼저 필요합니다(KI-41, 승인 대상) |
| Trail 밖 후보 안내의 점수·임계값·k (D-7 본안), 본문 첫 등장 인용 순서, DOI에서 arXiv ID 유도(KI-11) | Planned | 점수 산출 방식과 임계값은 OPEN |
| 평가 데이터셋 확대(사람이 검수한 질문·Gold), 기준선 비교 | Planned | 현재 E1·E3·RQ2는 소규모 탐색 평가 |
| `Reranker` 구현, 서버 영속 저장·삭제 API·토큰 남용 방지 | Planned | 재정렬 모델·후보 chunk 전송은 승인 대상 |
| FastAPI+LangGraph 서버, 전역 그래프·벡터 검색(FAISS, Kùzu, DuckDB), 서버 측 본문 수집 | Discarded | `backend/` 삭제(D-2) |

## 4. 결정

확정된 결정 D-1–D-29의 내용은 `docs/04_TECHNICAL_DECISIONS.md` §10이 기준입니다. 아래는 아직 확정되지 않았거나 값이 임시인 것만 모읍니다.

| ID | 내용 | 상태 |
|---|---|---|
| D-7 | Trail 밖 인용 대상 안내의 점수·임계값·k | 방향 DECIDED, 세부 OPEN. 최소 구현만 있음 |
| D-17 | 이력 글자 예산 6000·턴 상한 20 | DECIDED, 임시 값 |
| D-20 | 짧은 chunk 제외 50자 | DECIDED, 임시 값 (KI-24, KI-37) |
| D-24 | 계획기 k 표, 제한 시간 | DECIDED, 임시 값 |
| D-26 | `scope: global`에 저장된 초록 chunk 첨부 | DECIDED(적용 범위 해석은 확인되지 않음) |
| D-28 | Decisions 하이브리드 계획기 | PROPOSED. 문턱 값 미튜닝 |
| 호스팅 | 로컬 서버 + 터널, `server/hosting/` | PROPOSED. 외부 확인 대상(KI-18) |
| 대화 이력 TTL·요약 압축 | 도입하지 않음 | OPEN |
| Trail 이력(로컬 `trails`) 보존 한도·자동 삭제 | 도입하지 않음. 지우는 방법은 Trail 메뉴 설정의 기간별 수동 삭제뿐입니다(KI-41) | OPEN. 사용자 데이터 삭제 정책이라 승인 대상 |
| 논문 캐시 TTL 30일 | 적용 | 기간은 임시 값. 근거 있는 튜닝 아님 |

## 5. Known Issues

| ID | 내용 | 상태 |
|---|---|---|
| KI-11 | OpenAlex 해소 결과가 `arxivId`를 채우지 않습니다. DOI(`10.48550/arxiv.*`)에서 ID를 유도해야 합니다 | Open (D-7 선행 조건) |
| KI-14 | 수식이 chunk 텍스트에 렌더링 글자와 LaTeX로 이중 추출되던 문제 | **수정됨**(`PARSER_VERSION` 4, 수식은 LaTeX 한 번). 수정 전 파서 기준 코퍼스 5편 chunk 519개 중 97개(18.7%)의 텍스트가 달라집니다. 잔여: 파서 DOM 테스트 없음, 답변에 주는 영향 미측정, 저장된 논문은 재파싱 필요, E1·E3·RQ2 수치는 수정 전 텍스트 기준 |
| KI-15 | 추적되는 0바이트 `README.md` | 해결(README 이관, 절차는 사용자가 확인) |
| KI-16 | 빌드 산출물에 쓰이지 않는 asyncify ORT wasm(약 27 MB) 포함, `sidepanel` 청크 약 620 kB | Open (빌드 설정 변경이라 별도 검토) |
| KI-17 | 검색 범위에 임계값이 없어 인사말에도 상위 5개가 서버로 갑니다. 점수로는 분리되지 않았습니다(실험 F) | Open (잡담 게이트는 사용자가 직접 관리) |
| KI-18 | 서버 저장소가 메모리, 토큰 발급·요청 크기·레이트 리밋 없음. 주소가 공개되면 누구나 토큰을 받아 LLM 비용을 쓸 수 있습니다. Cloudflare 퀵 터널은 SSE 미지원·주소 변경·가동 보장 없음 | Open (호스팅·보존 정책과 함께 결정, 사용자 외부 확인 대상) |
| KI-19 | 프롬프트 효과 검증이 제한적입니다(문항 48·12개, 채점자 한 종류). `no_retrieval` 직접 답변과 저자 의도 단정 금지 준수는 평가하지 않았습니다 | Open |
| KI-20 | `localSearch.ts`가 최상위 `onnxruntime-web` 1.31.1을 쓰고 Transformers.js는 중첩된 1.31.0-dev를 씁니다 | Open (하네스에서는 동작) |
| KI-21 | 모델 MIT 고지문의 저작권자가 허브에 표기되어 있지 않습니다. 고지문 표기는 허브 모델 카드의 인용 정보를 근거로 했고 저작권자 확인은 없습니다 | Open (저작권자 확인은 사용자) |
| KI-22 | `extension/src/lib/types/index.ts`의 `TrailSession`·`TrailNode`가 미사용 | Open (삭제는 승인 대상) |
| KI-24 | 제목형 짧은 chunk가 그림·표 안 `p.ltx_p`일 가능성(DOM 미확인) | 완화(D-20) |
| KI-25 | 실패한 OpenAlex 조회가 캐시되지 않습니다 | 완화(D-21 쿨다운) |
| KI-26 | 계획 단계의 평가는 `gpt-6-luna` 한 모델·프롬프트 보강에 쓴 질문 세트로만 깨끗합니다. 서버 경유 지연 미측정, 제한 시간·k 표는 임시 | Open |
| KI-27 | **임베딩 순위의 민감도.** batch 구성, 런타임(Node 대 WASM), chunk 한 글자 편집이 모두 5위 안팎 순위를 바꿉니다. 제품 passage batch는 1로 바꿨으나 런타임 차이는 남습니다. **q8 양자화가 원인인지는 분리하지 못했습니다.** q8 대 fp32 비교는 벡터 코사인 ≥ .994(n=8, 실험 B)뿐이고, 같은 런타임·batch에서 두 모델의 top-5 일치나 recall을 비교한 적이 없습니다. 05b KI-27의 "양자화 스케일·패딩 계산 순서"는 확인되지 않은 가설입니다. 같은 런타임·batch에서는 벡터가 재현됩니다(1−cos ≤ 7e-7)(실험 R·S, 05c) | Open. 방법 간 1–2문항 차이는 효과로 해석하지 않습니다. E1은 batch 16 Node 하네스라 범위로 인용. 검증하려면 fp32 모델 파일이 필요합니다(저장소에 없고 이 작업 환경은 모델 허브에 접근할 수 없습니다). 새 모델 아티팩트라 도입은 승인 대상입니다 |
| KI-28 | 계획기가 자기완결적 단일 질문을 바꿔 써서 recall이 낮아질 수 있습니다(Qasper −.024~−.070) | Open (원인은 가설) |
| KI-29 | 계획 없이 질문 그대로 검색하는 대체 경로에서 일반 질문이 근거 부족 표시 없이 답해진 사례 1건 | Open (1건 관찰) |
| KI-30 | Decisions 하이브리드 평가: action 134/135, scope .924, 지연 중앙값 .265초. 단일 recall은 fixed-5와 같습니다 | Open (단일 실행, 합성 쌍) |
| KI-31 | 참고문헌 "[N]" 표시를 인쇄 번호(`label`) 우선으로 고쳤으나 목록 위치가 인쇄 번호와 달랐던 원인은 확인하지 못했습니다 | Open |
| KI-32 | 표 chunk를 추가했습니다. 표 chunk가 다른 질문의 상위 근거를 흐리는 정도는 미확인 | Open |
| KI-33 | 임베딩을 Web Worker로 옮겼습니다. 실제 사이드패널의 Worker 로드·`vite dev` 경로·실제 PC 속도는 항목별 기록이 없습니다 | 사용자 확인 포함 여부 미상 |
| KI-34 | 짧은 chunk가 질문 어휘를 갖지 않으면 순위가 낮습니다. 제목 접두는 질문 원문 검색에서 recall +.055이나 E1에서는 구분되지 않았습니다 | Open (제품 미적용) |
| KI-35 | 답변이 다른 논문의 내용을 현재 논문이나 다른 논문의 것으로 서술하는 사례(E3 개별 점검 3건) | Open. 프롬프트 변형 V1은 채택 기준 미충족으로 적용하지 않았습니다. 현재 논문 표시·논문 제목 전송은 전송 범위·API 계약 변경이라 승인 대상 |
| KI-36 | 인용 대상 논문 안 질의 상위 5개에 부록 chunk가 많습니다. 부록 감점은 Qasper에 부록이 없어 독립 검증 불가 | 메모 |
| KI-37 | 목록·열거형 내용이 항목별 짧은 chunk로 쪼개지고 D-20과 겹쳐 순위가 밀립니다(E1, 5문항·5편) | Open (연속 목록 항목 묶기는 후보, 요청 전 미착수) |
| KI-39 | 영속 임베딩, Trail 잠정/확정, New Trail 수정, 논문 TTL, `trails` store, Trail 메뉴·기록 삭제, 탭 파서 주입은 **실제 확장 사이드패널에서 확인하지 않았습니다.** 헤드리스 Chrome(일반 페이지, 시드 데이터, chrome.storage는 가짜)에서는 v3·v4 → v5 업그레이드, TTL 삭제 루프, 임베딩 백엔드, trails 저장·복원·New Trail, 예전 세션 이관, 질문 뒤 저장·복원, Trail 메뉴(목록·이동·기간별 삭제·ripple)가 통과했습니다. 파서 주입은 임시 확장에서 통과했습니다. 미확인: 실제 사이드패널·실제 `chrome.storage`·실제 arxiv.org 탭에서의 파서 주입·실제 모델 벡터로 벡터 재사용, 사이드패널을 닫았다 열 때의 시점 문제, 점선 칩 표시, 실제 사용자 데이터가 든 DB 업그레이드 | Open (사용자 확인 필요) |
| KI-40 | 임베딩 영속 저장소에 용량 상한이 없습니다(논문 TTL이 오래된 논문과 임베딩을 지우지만 30일 안에 많은 논문을 열면 쌓입니다). 논문당 약 150 KB 추정(384차원 float32, 논문당 약 100개 chunk 가정, 측정 아님) | Open (정책은 승인 대상) |
| KI-41 | Trail 이력(`trails`)은 "New Trail"을 누를 때마다 쌓이고 **자동 삭제·보존 한도가 없습니다.** 지우는 방법은 Trail 메뉴 설정의 기간별 수동 삭제(전체·1시간·24시간·7일)뿐이고 Trail 하나만 골라 지우는 기능은 없습니다. Trail 메뉴는 최근 8개만 보여 줍니다. 레코드마다 메시지 200개·약 2 MB가 상한이라 많이 쌓이면 커질 수 있습니다. 전체 삭제는 확인 단계를 거치지만 나머지 기간은 확인 없이 한 번에 실행됩니다. 이전 Trail에 속한 논문 캐시는 TTL로 지워지므로 Trail 메뉴로 열면 사라진 논문은 다시 열어야 합니다 | Open (자동 삭제·한도 정책은 승인 대상. 수동 삭제 화면은 구현) |
| KI-42 | `node_modules`가 심볼릭 링크일 때 `.gitignore`의 `node_modules/`(슬래시)는 디렉터리만 걸러 링크가 `git add`에 잡힙니다 | **해결**: `.gitignore`가 `node_modules`(슬래시 없이)로 걸러 추적하지 않습니다 |
| KI-43 | 프론트엔드와 서버의 전송 상한이 한 곳에서 어긋납니다. `buildChatPayload`는 근거마다 `referenceIds`를 100개로 자르지만 `references` 전체 개수는 자르지 않는데, 서버 `ChatRequest.references`는 최대 100개(`MAX_REFERENCES`)다. 근거 10건이 서로 다른 인용을 합쳐 100개를 넘기면 서버가 422로 거부합니다(합성 payload로 재현: 근거 10건·인용 150개 → `too_long`). 실제 논문에서 발생하는 빈도는 측정하지 않았습니다. 나머지 상수(`MAX_EVIDENCE`, `MAX_EVIDENCE_TEXT`, `MAX_QUESTION`, `MAX_REFERENCE_IDS`, `MAX_AUTHORS`, 계획기 `MAX_QUERIES`·`MAX_QUERY_CHARS`)는 양쪽 값이 같습니다. 양쪽을 대조하는 테스트는 없습니다 | Open (수정은 전송 데이터 범위에 영향을 줄 수 있어 승인 대상) |

해결됨: KI-1, 2, 3, 4(제한적), 5, 6, 7, 8(제한적), 9, 10, 12, 13, 23, 38(테스트에서 클라이언트를 닫음).

## 6. 실험 요약

모두 소규모 탐색이며 제품 성능 주장에 쓰지 않습니다. 조건·수치·한계는 `experiments/`의 문서에 있고, A–F는 결론만 기록합니다(저장소에 코드·기록이 없습니다).

| ID | 주제 | 결론 한 줄 | 코드·문서 |
|---|---|---|---|
| A | 논문 1편 검색기 비교(질문 21×3) | Dense ≥ BM25, Hybrid는 Dense보다 낫지 않음, 한국어 질문은 BM25 0건·Dense R@5 .86 | 없음 |
| B | 모델 파일 검증 | SHA-256 일치, q8 대 fp32 코사인 ≥ .994(n=8) | 없음 |
| C | 확장 로드(합성) | 점수가 0.71–0.78에 몰려 절대 임계값으로 무관 질문을 가르기 어렵습니다 | 없음 |
| D–E | 서버 e2e(스텁), 고아 캐시 정리 | 요청 본문이 승인 필드뿐, 401→재발급 동작 | 없음 |
| F | 잡담 게이트 | 인사·잡담이 관련 질문과 점수가 겹쳐 분리되지 않음 | 없음 |
| G | 질문 유형 판별 | centroid .855·kNN .726(n=62, AI 작성) | `query-routing/scripts/run_router_prototypes.mjs` |
| H | Qasper 동적 k | Adaptive-k가 고정 k보다 낫지 않음(미적용) | `query-routing/scripts/run_adaptive_k.mjs` |
| I | 복합 질문 분해 | 작은 K에서만 joint 적중 개선 | `query-routing/scripts/run_compound.mjs` |
| J | 한국어 대 영어 질의(n=30) | K=5 recall .600으로 같음 → 번역 단계 없음(D-27) | `query-routing/scripts/run_ko_vs_en.mjs` |
| K–N | 계획기 평가 | 행동 134/135(M), 질의 재작성은 recall을 올리지 못함(N, planner−fixed-5 −.070). 1차(Groq)는 레이트 리밋 오염으로 미인용 | `query-routing/scripts/eval_planner.py`, `run_planned.mjs` |
| O | 제목 접두·이웃 확장 | 제목 접두 K=5 +.055, 이웃 확장 이득 없음. 제품 미적용 | `query-routing/scripts/run_retrieval_variants.mjs` |
| P–S | E3 코퍼스 8편·48문항, 기준선, 제품 경로 측정 | B 주 조건. 방법 간 차이는 모두 비유의. batch 1 chunk당 309–320 ms | `e3-relation/docs/RQ3_RESULT.md`, `DESIGN_DRAFT3.md` §10 |
| T–U | E3 답변 321건 | 인용 유효성 1.00. B가 높은 층(S2a·S2b)은 A의 Gold 적중이 구조상 0인 것과 같은 모양. 비교 비유의(최소 p=.125) | `e3-relation/docs/RQ3_RESULT.md`, `ANSWER_STAGE_DRAFT.md` §12 |
| V | C1 진단 | 병목은 논문 라우팅이 아니라 한 논문 안 chunk 매칭 | `e3-relation/docs/DESIGN_DRAFT3.md` §10, `e3-relation/scripts/c1_diag.py` |
| W | KI-35 프롬프트 변형 | V1 미채택(P 악화 없음 규칙 미충족) | `ki35-attribution/docs/KI35_RESULT.md` |
| X | RQ2 인용 맥락(12문항) | 인용 대상 논문 요점 Pb: A0 .04, A .14, B(초록) .75, C(검색) .33, CO(오라클) .92 | `rq2-citation-context/docs/RQ2_RESULT.md` |
| Y | C'' 검증과 실현 가능성 | Qasper에서 제목+질문 질의가 Recall@5를 .582→.315로 낮춤. C 계열 튜닝 종료 | `rq2-citation-context/docs/RQ2_C2_RESULT.md`, `RQ2_C_FEASIBILITY.md` |
| Z | E1 청킹 비교(27문항, B=3,000자) | 제품 chunker 20/27, 400자 11/27, 600자 15/27, 제목 접두 21/27. S−F400 +.333, S−F600 +.185(p=.125). 목록형은 약함(KI-37) | `e1-chunking/docs/E1_RESULT.md` |
| AA | 수식 표현(LaTeX 대 렌더링 글자) | 구분되지 않음(p=.134) → LaTeX 유지. 한 글자 편집이 순위를 바꾼 사례(KI-27) | `ki14-math-repr/docs/MATH_REPR_RESULT.md` |

## 7. 브랜치

| 브랜치 | 역할 | 상태 |
|---|---|---|
| `main` | 최종본만 관리 | 빈 Initial Commit. 병합은 승인 항목 |
| `progressed` | 사용자의 개발 과정 | dev의 PR을 merge commit으로 병합 |
| `claude/dev` | 완성본만 올리는 브랜치, 병합 판단선 | 작업 시작 시 `progressed`와 같은 커밋 |
| `claude/wip` | 모든 작업의 시작점: 시도·실험·구현(PR 대상 아님, `--force-with-lease` 사전 승인) | dev 끝에서 시작, 완성본을 dev로 옮긴 뒤 같은 트리 |
| `experiment/api-test` | 보류 | — |

`experiments/`의 Python 테스트 일부(`test_answer_run`, `test_rq2_inputs`)는 gitignore된 `.work/` 산출물이 있어야 통과합니다(없으면 실패). 논문 본문은 어느 브랜치에도 커밋하지 않습니다(논문별 라이선스).

## 8. 승인·확인 대기

| 항목 | 담당 | 비고 |
|---|---|---|
| 프로젝트 라이선스 | 사용자 | All Rights Reserved(`LICENSE`). 사업단 제출 규정에 맞춰 바꿀 수 있습니다 |
| 교수 확인: AI 사용 규정, AI 보조 커밋의 평가 반영, `main` 결합 방식, 평가 기준 | 사용자 | 외부 확인 |
| 호스팅·보존·로그 정책, LLM 비용·한도 (KI-18) | 사용자 | 외부 확인, 승인 항목 |
| 모델 저작권자 확인 (KI-21) | 사용자 | 허브 토론 문의 초안 전달, 발송 여부 미확인 |
| Trail 이력의 보존 한도·자동 삭제 정책 (KI-41) | 사용자 승인 | 사용자 데이터 삭제 정책. 수동 기간별 삭제는 이미 있습니다 |
| 파서 테스트용 `vitest`·`jsdom`, 재정렬 모델, 재정렬 API용 후보 chunk 전송 | 사용자 승인 | 새 의존성·전송 범위 |
| D-28(Decisions 하이브리드) 채택·폐기 | 사용자 | 평가에서 생성형보다 낫지 않으면 폐기 |
| C 계열(인용 맥락) 제품 적용, 새 문항 세트, C''' | 사용자 결정 | 이번 연구에서 마감, 향후 연구 |
| 보고서(논문 형식 결과보고서, 사업단 요약 보고서) | 사용자가 직접 작성 | 이 문서와 PR이 자료입니다 |

## 9. 다음 작업

1. D-6 잔여: 이미 확정된 논문을 열 때 이전 Trail 불러오기 묻기, `referredFrom`. 이력 자동 삭제·보존 한도(KI-41)는 승인이 먼저 필요합니다.
2. 사용자 확인: 실제 확장 사이드패널에서 영속 임베딩, Trail 저장소·메뉴·기록 삭제, 탭 파서 주입을 확인합니다(KI-39).
3. 선택: KI-37 목록 chunk 묶기, 수정 파서로 E1 재측정, q8 대 fp32 검색 수준 비교(KI-27, fp32 파일 필요·승인 대상).
4. KI-43: `references` 전체 개수를 서버 상한에 맞춥니다(전송 데이터 범위에 닿으므로 승인 대상).
