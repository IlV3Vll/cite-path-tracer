> **보관본 안내 (2026-11-16 17시 시점 스냅샷)**
> 05 구현 현황을 슬림하게 재구성하기 전의 전체 본문이다. 실험 결과 A~D 상세, D-6 상세, 변경 이력 전체를 담고 있다.
> 이후 05는 현재 상태 문서로 줄였고, 상세 기록은 이 파일에서만 관리한다(`docs/experiments/`는 `claude/dev`에서 gitignore, 이 브랜치에서는 `git add -f`).
> 아래 본문의 "PR #9(열림/미병합)" 표기는 스냅샷 시점 기준이며 PR #9는 이후 병합되었다(f71c75b).

---

# Implementation Status

> 이 문서는 프로젝트의 현재 구현 현황을 관리한다. 작업마다 바뀌는 상태 문서이므로 저장소(`docs/`)에는 두지 않고 이 프로젝트에서만 관리한다.
> 실제 코드와 테스트 결과를 기준으로 갱신하며, 확인되지 않은 기능을 완료로 표시하지 않는다.
>
> 초기 작성 시점: 2026-11-11
> 최종 갱신: 2026-11-11 (D-11, D-12 승인 반영, 저장소 재점검 `progressed` 18037a9 반영, 2026-11-16 모델 파일 검증, PR #8 병합 반영, PR #9(생성 서버, LLM 어댑터, 삭제 묶음) 반영)
> 검증 기준: `npm test` 36건(순수 함수. PR #6 기준 11건 + PR #7 신규 25건), `tsc --noEmit`, `npm run build` 통과. 파서(DOM)와 IndexedDB 동작은 저장소 밖 임시 환경(jsdom, fake-indexeddb)에서 **직접 작성한 합성 fixture**로만 확인했다. **사용자 보고(2026-11-11): PR #6 반영본의 확장이 여전히 정상 동작한다.** 다만 확인 범위(어떤 논문, 기존 v2 캐시가 있는 프로필의 업그레이드, 서버 호출 여부)는 전달받지 못해 `Needs Verification`을 유지하고 `Completed`로 올리지 않았다. 실제 arXiv 논문 파싱 결과와 Svelte UI의 체계적 검증은 하지 않았다. **2026-11-11 저장소 재점검: `progressed` 18037a9에서 `npm ci` 후 `npm test` 36건 통과, `tsc --noEmit` 진단 없음, `npm run build` 성공을 다시 확인했다(작업 트리 변경 없음). 파서(DOM)·IndexedDB·Svelte UI는 여전히 자동 테스트가 없고 이번에도 실행하지 않았다.**
> 코드 기준점: GitHub `IlV3Vll/cite-path-tracer`, 기준 브랜치 `progressed`(f42347e, PR #8 병합 결과 e442905 위에 사용자의 onnxruntime-web 의존성 커밋). `claude/dev`(1c8cf16)는 `progressed`를 병합한 뒤 커밋 10개를 더한 상태이며 **PR #9(열림)에서 사용자의 검토·병합을 기다린다**. `claude/wip`(e8ecc22)는 토크나이저·임베더·manifest를 `claude/dev`로 옮긴 뒤에도 보관한다(실험 스크립트 `experiments/*`는 옮기지 않았다).
>
> 2026-11-16 추가 검증(PR #8, 병합됨): `npm test` 39건(토크나이저 1건, `toEvidenceItems` 2건 추가), `tsc --noEmit`(저장소 밖 TypeScript 5), `npm run build` 통과. 저장소 밖 임시 하네스 확장(복사본, `side_panel`을 하네스 페이지로 바꾼 빌드)을 실제 Chrome에 로드해 **일반 탭에서 연 확장 페이지**로 확인했다(§3 "실험 결과 C"). 합성 논문 6 chunk 기준이며 실제 arXiv 논문, 실제 사이드패널, 검색 품질 평가는 아니다.

## 1. Status Definitions

- `Completed`: 구현 및 검증 완료
- `In Progress`: 구현 진행 중
- `Planned`: 구현 예정
- `Blocked`: 외부 의존성 또는 미해결 문제로 진행 불가
- `Needs Verification`: 코드는 존재하나 실행·테스트로 충분히 검증되지 않음
- `Discarded`: 사용자가 폐기하기로 결정함. 코드는 저장소에 남아 있을 수 있음

결정 상태(DECIDED / PROPOSED / OPEN)는 `04_TECHNICAL_DECISIONS.md`의 규칙을 따른다. 확정된 결정 D-1~D-8은 04 §10에도 기록되어 있다.

## 2. 범위 결정 (2026-11-11)

| ID | 결정 | 상태 | 비고 |
|---|---|---|---|
| D-1 | Backend Fallback(서버 측 메타데이터·초록 보조 조회)은 MVP에서 제외한다. | DECIDED | 00, 01, 02 서술은 PR #4에서 정리됨 |
| D-2 | 기존 backend 구현은 "이전 시도"로 보고 폐기한다. | DECIDED | 사용자가 폐기를 허용함. `scripts/`는 2026-11-16 승인(`scripts/` 한정)에 따라 삭제했다(PR #8, 910a837). `backend/`도 2026-11-16 승인에 따라 삭제했다(PR #9, 별도 커밋 adbf679) |
| D-3 | 생성 API에는 프론트엔드에서 정제한 chunk만 전송한다. | DECIDED | 임베딩, 전체 본문, Trail 구조는 전송하지 않는다. **2026-11-16 필드 범위 확정(D-13): PR #9로 구현** |
| D-4 | 대화 이력은 서버가 보관하고, LLM 호출에는 이력을 포함한다. | DECIDED | 보존 기간, 삭제 정책, 이력 길이 상한은 미정 |
| D-5 | 사용자 분리: 서버가 발급하는 익명 Bearer 토큰을 사용하고, 대화는 (사용자, conversation)으로 키잉한다. conversationId는 Trail과 1:1로 한다. 계정 로그인은 보류한다. | DECIDED | 근거 chunk는 서버에 저장하지 않고 질문·답변만 저장하는 안은 2026-11-16 D-14로 확정. evidenceId는 `T{질문 순번}E{번호}`(클라이언트 부여, 대화 안에서 유일)로 정했다. 구현: PR #8 |
| D-6 | Trail은 페이지 단위로 개별 생성한다. 상단 패널에서 Trail 이력을 열람하고 "새 연결" 버튼을 둔다. 독립적으로 연 페이지를 이력 패널에서 기존 Trail에 병합하는 경우와 링크(참고문헌 목록, 답변 말미) 진입은 임시 연결이며, prompt를 작성하면 확정 연결이 된다. 임시 연결은 질문 없이 이탈하면 삭제한다. 검색 범위는 Trail별로 격리한다. 이력은 IndexedDB에 영속화한다. 상세는 아래 "D-6 상세" 참고. | DECIDED | 2026-11-11 해석 및 병합 규칙 확정 |
| D-8 | Trail의 로그인 기반 서버 동기화는 이번 단계에서 도입하지 않는다. | DECIDED | 나중을 위해 ID는 UUID, `updatedAt`을 두는 것만 선반영. 동기화 로직은 만들지 않음 |
| D-9 | 사용자 질문 언어에 한국어를 포함한다. 논문 본문은 영어다. | DECIDED | 2026-11-11 사용자 결정. 04 §10에 반영함(PR #8, 45bc2ce). 영향: 현재 BM25 토크나이저는 한국어 질문에서 0건을 반환(아래 §3 Retrieval). 다국어 임베딩 필요, 영어 전용 cross-encoder는 한국어 질문에 부적합 |
| D-10 | 브라우저 내 모델 실행용 `@huggingface/transformers`(onnxruntime-web 포함) 의존성 추가를 허용한다. 필요 시 manifest `offscreen` 권한 추가도 허용한다. | DECIDED (승인) | 2026-11-11 사용자 승인. 모델 선택은 미확정. 사이드패널에서 직접 실행 가능한지 먼저 검증하고, 권한을 추가하면 PR에 사유를 명시한다. 재정렬 API로 후보 chunk를 전송하는 안은 **승인하지 않음**(D-3 경계 유지, 로컬 실행 가능성부터 확인) |
| D-11 | 로컬 모델 실행을 위해 manifest에 `content_security_policy.extension_pages`의 `'wasm-unsafe-eval'`과 `cross_origin_embedder_policy` / `cross_origin_opener_policy`(스레드용)를 추가한다. | DECIDED (승인) | 2026-11-11 사용자 "1. 승인". 질문이 CSP와 COOP/COEP를 함께 물었으므로 둘 다 승인으로 해석했다. 사유를 PR에 명시한다. COOP/COEP가 다른 확장 기능(외부 리소스 로드)에 영향을 주는지는 미확인이라 적용 후 사이드패널 동작을 확인해야 한다 |
| D-12 | 임베딩 모델 가중치는 확장에 포함해 배포한다(런타임 허브 다운로드 안 함). | DECIDED (승인) | 2026-11-11 사용자 "2. 확장에". 외부 서비스 접속이 없고 전송 경계는 그대로다. 영향: 패키지에 약 118 MB(모델) + 27 MB(ORT wasm) 추가. 모델 파일은 공식 출처(`intfloat/multilingual-e5-small`의 ONNX 변환본)에서 받아 라이선스와 해시를 확인해야 하며, 작업 환경은 허브에 접근할 수 없으므로 사용자가 파일을 제공하거나 사용자 PC에서 받아야 한다. 실험에 쓴 제3자 재배포본은 쓰지 않는다. **2026-11-16: 사용자가 허브에서 받은 파일을 제공했고 SHA-256을 확인했다. q8 파일은 실험에 쓴 npm 재배포본과 바이트 동일하다(§3 "실험 결과 B"). 라이선스는 미확인** **2026-11-16 사용자 결정: 공식 출처에 원 모델 `intfloat/multilingual-e5-small`(huggingface.co/intfloat/multilingual-e5-small)을 ONNX 변환본 허브 `Xenova/multilingual-e5-small`과 병기하고(04 §10 반영), 가중치는 `.gitignore` + `npm run model:install`(파일별 SHA-256 검증 후 복사)로 둔다(구현: PR #8). 빌드 산출물의 wasm은 plain 14 MB 외에 쓰이지 않는 asyncify 27 MB가 함께 들어가 약 41 MB다(KI-16)** |
| D-13 | 생성 API 전송 필드(2026-11-16 승인): 근거 chunk마다 `evidenceId`, `paperId`, `chunkId`, `sectionHeading`, `text`, `referenceIds`, 그 chunk가 인용한 참고문헌의 `{paperId, refKey, label, title, authors, year}`. 제외: `rawText`, URL, DOI, 임베딩, 점수, Trail 구조, 전체 본문, 전체 참고문헌 목록 | DECIDED (승인) | 사용자가 "최소 필드 + 참고문헌 메타데이터" 안을 승인했다(제안 이유: 본문에는 `[3]` 표기만 있어 서버가 인용 대상을 알 수 없다). 계약 전문은 02 §2.9, 04 §10. 구현: PR #8. `paperId`를 참고문헌 항목에 넣은 것은 refKey가 논문 안에서만 유일하기 때문이다(구조상 필요, 승인한 데이터 종류 안) |
| D-14 | 서버는 근거 chunk(`text`, 참고문헌 메타데이터)를 저장하지 않고 로그에도 남기지 않는다. 질문과 답변만 저장한다 | DECIDED (승인) | 2026-11-16 사용자 "인정"(제안 수락). 서버 테스트로 확인(저장소 덤프·로그에 본문 없음). 단, 전달받은 LLM 제공자의 보존 정책은 별개이며 제공자가 정해지지 않았다 |
| D-15 | 생성 서버는 기존 `backend/`를 개조하지 않고 새로 만든다(`server/`) | DECIDED (승인) | 2026-11-16 사용자 "새 서버". `backend/`는 이후 삭제했다. **호스팅과 LLM 제공자의 비용·한도는 승인되지 않았다**(모델은 D-16) |
| D-7 | 인용 대상 본문이 Trail에 없을 때, 관련도가 임계 이상인 후보 상위 k개를 답변 말미에 "Trail에 연동하려면 열어 보세요" 링크로 제시한다. | DECIDED (방향) | 점수 산출 방식, 임계값, k는 OPEN (§7 참고) |

### D-6 상세 (2026-11-11)

**사용자가 지정한 규칙**
1. Trail은 페이지 단위로 개별 생성된다.
2. 패널 상단에서 Trail 이력을 볼 수 있고, "새 연결" 버튼이 있다. 기본 화면은 새 연결 창이다.
3. 독립적인 경로로 연 페이지에서 이력 패널을 열어 기존 Trail을 선택하면 그 Trail에 병합되며, 이때는 임시 연결이다. prompt를 작성하면 확정 연결이 된다.
4. 참고문헌 목록의 링크 또는 답변 말미에 제시한 링크로 연 경우도 기본은 임시 연결이다.
5. 이 이력은 로컬 캐시로 영속화한다.
6. 로그인 후 서버 동기화는 이번 단계에서 도입하지 않는다 (D-8).

**확인된 해석 (2026-11-11)**
- "새 연결"은 새 Trail(새 대화) 시작이며 기존 "New Trail" 버튼을 대체한다.
- 기존 Trail 선택은 "병합"이다: 독립적으로 열린 페이지가 이력 패널에서 선택한 기존 Trail에 합류한다. 같은 Trail 안의 이전 논문을 다시 여는 경우는 별도로 정의되지 않았다.
- 임시 연결 상태에서 질문 없이 이탈하면 해당 노드를 삭제한다.
- 다른 Trail에서 확정된 논문은 현재 Trail의 검색 범위에 들어가지 않는다.
- "cache 파일"은 IndexedDB로 구현한다.
- 병합은 병합하려는 페이지의 자체 Trail에 질문(확정 연결)이 없는 경우에만 허용한다. 확정된 대화를 가진 Trail은 다른 Trail에 병합할 수 없다 (두 대화의 병합을 피하기 위함).
- 병합 직후 질문하면 병합 대상 Trail의 대화(`conversationId`)로 이어진다.
- 이미 Trail에 확정된 논문 페이지가 새로 열리면, 이전 Trail이 있다는 안내와 함께 불러올지 사용자에게 묻는다. "불러오기"를 고르면 해당 Trail을 복원하고, 그렇지 않으면 독립적인 새 Trail로 시작한다. (사용자가 해석을 위임함. 같은 Trail 안에서 이전 논문을 다시 여는 경우는 재방문 기록만 남기고 상태는 바꾸지 않는다.)
- 임시 연결은 탭을 닫을 때 삭제한다.

**구현 해석 (제안)**
- 병합 후에는 선택한 Trail의 `conversationId`로 대화가 이어지고, 병합된 페이지는 `referredFrom` 없이 "수동 병합" 출처로 기록한다. 링크 이동 출처와 구분해 저장한다.
- 독립 페이지의 자체 Trail은 첫 prompt 전까지 이력에 남기지 않는 임시 상태로 둔다. 이렇게 하면 질문 없이 병합하는 경우 빈 Trail이 남지 않고, 삭제 규칙과도 일치한다.
- 노드에 연결 상태 `tentative` | `confirmed`를 둔다. 검색 범위는 "현재 페이지 + 활성 Trail의 confirmed 노드"로 한다. 이 규칙은 스치듯 연 논문이 검색 범위에 섞이는 문제(이전 검토 의견)를 줄인다.
- 데이터 모델 초안: `Trail {trailId(UUID), conversationId, createdAt, updatedAt, nodes[{paperId, status, referredFrom?, visitedAt, confirmedAt?}]}`. 방문·이동·인용 관계는 구분해 저장한다.
- 이동 출처 기록: 현재 `ReferenceItem.svelte`는 단순 `<a target="_blank">`라 출처를 남길 수 없다. 클릭 시 이동 의도(대상, 출처 Trail, 시각)를 기록하고, 새 탭에서 파싱될 때 매칭하는 방식이 필요하다. 어떤 Trail과도 연결되지 않은 채 열린 페이지는 새 Trail을 만든다 (규칙 1).
- 탭 ↔ Trail: 현재 사이드패널은 전역이고 `chatStore`는 싱글턴이다. Trail이 페이지 단위가 되면 탭 전환 시 해당 탭의 Trail을 복원해야 하므로 tabId → trailId 매핑이 필요하다.
- 영속화: "cache 파일"은 기존 IndexedDB(`scholar_global_cache`)에 `trails` store를 추가하는 것으로 해석한다. PR #6의 변경이 DB를 v3으로 올렸으므로 `trails` store는 **v4**가 된다. 다만 Trail 이력은 사용자 데이터이므로 논문 캐시의 만료 정책과 분리해야 한다.
- 이 결정으로 02 §6의 "여러 개의 독립된 Trail을 지원할 것인가?"는 지원하는 것으로 정리된다. 대신 다른 Trail에서 읽은 논문은 현재 Trail의 검색 범위에 들어가지 않는다 (확정).
- D-7의 "답변 말미 링크"는 규칙 4와 일치한다. 해당 링크로 연 논문은 임시 연결이며, 이후 질문하면 확정된다.

## 3. Implemented Components

`progressed`(18037a9, PR #6·#7 병합 후) 기준 구현이다. `claude/wip`에만 있는 항목은 항목 이름에 따로 표시한다.

### Browser Extension

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| 기본 구조 | Needs Verification | manifest.json, background/index.js, sidepanel.html, main.js, vite.config.js | background는 사이드패널 설정과 PING만 처리. 빌드는 성공 |
| 현재 페이지 접근·전달 | Needs Verification | pageClassifier.ts, contextHopper.ts, arxivDocumentExtractor.iife.ts | content script가 등록한 전역 함수를 executeScript로 호출. PR #6 변경: paperId 정규화, `chrome.storage` 쓰기 제거 |
| Chat Panel | Needs Verification | ChatPanel / MessageList / InputArea / StatusBadge .svelte | 서버가 보내는 `graph_data`는 렌더링하지 않음. PR #6 변경: 미구현 기능을 안내하던 문구 정정 |

### Paper Parsing

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| arXiv 논문 페이지 파싱 | Needs Verification | arxivParser.ts | `arxiv.org/html/{신형 ID}`만 지원. 구형 ID 미지원. PR #6 변경: paperId에서 버전 접미사 제거 |
| 메타데이터 추출 | In Progress | pageClassifier.ts, arxivParser.ts | authors, abstract, date는 추출하지만 캐시에 저장하지 않음. 저장되는 것은 title뿐 |
| 섹션·본문 추출 | Needs Verification | arxivParser.ts | `p.ltx_p`만 수집. PR #6 이전에는 문단이 `string[]`이며 referenceIds가 없었다. PR #6 변경: `ParagraphItem{chunkId, text, referenceIds}`. 합성 fixture로만 확인 |
| 참고문헌 추출 | Needs Verification | arxivReferenceParser.ts | 휴리스틱 기반. 샘플 논문으로 품질 미확인 |
| 본문 내 인용 위치·문맥 추출 | Needs Verification | arxivParser.ts | PR #6 변경: 인용에 `refKey / sectionId / chunkId` 부여하고 영속화. `p.ltx_p` 밖(표·목록·캡션)의 인용은 `chunkId=null`. 합성 fixture로만 확인 |

### Local Storage

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| IndexedDB 기반 논문 캐시 | Needs Verification | globalPaperCache.ts, chatStore.svelte.ts(registerPaper), paperModel.ts | PR #6 이전은 DB v2. PR #6 변경: DB v3, 식별자 인덱스. v2→v3 업그레이드는 fake-indexeddb로만 확인 |
| 캐시 조회 | Planned | globalPaperCache.ts | `getPaper`, `getChunksForTrail`(, PR #6의 `findPaperIdByIdentifier`)가 정의되어 있으나 호출하는 곳이 없음 |
| 캐시 갱신·중복 처리 | Needs Verification | globalPaperCache.ts(upsertPaper) | 병합 로직 있음. PR #6 변경: 본문 없는 재파싱 시 chunks·citations·parserVersion을 함께 보존. 만료 정책 없음 |

### Data Model (PR #6 병합)

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| 정규 paperId (버전 접미사 제거) | Needs Verification | ids/arxivId.ts | 단위 테스트 통과. 신형 ID만 지원 |
| chunk 메타데이터 (`sectionId`, `paragraphIndex`, `referenceIds`) | Needs Verification | types/index.ts, paperModel.ts, arxivParser.ts | `paperId`는 chunk에 저장하지 않고 조회 시 `TrailChunk`에서 부여 |
| citation 영속화 (`CachedPaper.citations`) | Needs Verification | types/index.ts, paperModel.ts | `targetRef`는 저장하지 않고 `refKey`만 보존 |
| 식별자 인덱스 | Needs Verification | globalPaperCache.ts | `byArxivId` / `byDoi` / `byOpenAlexId`. 소비하는 코드는 아직 없음 |
| parserVersion | Needs Verification | paperModel.ts | 현재 2. 레거시(없음)는 읽을 때 1로 정규화. 이때 `referenceIds=[]`, `citations=[]`는 "정보 없음"이다 |

### Citation Interface

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| Reference Popover | Needs Verification | ReferencePopover.svelte, ReferenceItem.svelte | 참고문헌 목록 팝오버. 본문 인용 표기와 연동되지 않음 |
| 참고문헌 클릭 시 이동 | Needs Verification | ReferenceItem.svelte | 새 탭 링크. 이동 출처(referredFrom)는 기록하지 않음 |
| 인용 정보와 논문 정보 연결 | In Progress | referenceLinkResolver.ts, openAlexClient.ts | 외부 링크 해소는 있음. 캐시된 논문과의 매칭은 없음 (식별자 인덱스는 PR #6에서 준비됨) |
| 본문 인용 클릭 → 질문 | Planned | - | 없음 |

### RAG Pipeline (Client)

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| RAG API Client | Needs Verification | ragClient.ts, chatPayload.ts | **PR #9(미병합)**: 새 계약 `/v1/session`, `/v1/chat`로 교체. 익명 토큰은 `chrome.storage.local`에 보관, 401이면 재발급 후 1회 재시도. 기존 `/api/chat`·`{tabId, doi, prompt, url, title}` payload 제거. 합성 논문·스텁 생성기·실제 Chrome에서 end-to-end 확인(실험 결과 D). KI-4 정적 판단은 서버 CORS(`ALLOWED_ORIGINS`)로 대체되었고 COEP 하 확장 페이지에서 CORS fetch 동작을 확인했다 |
| SSE 기반 응답 수신 | Needs Verification | ragClient.ts, sse.ts | `chunk` / `done` / `error` 파싱(`graph_data`는 새 계약에 없어 제거). 파서는 순수 함수로 분리해 테스트 2건 |
| Chat 상태 관리 | Needs Verification | chatStore.svelte.ts | in-memory. 이력은 서버 보관(D-4)으로 전환 예정 2026-11-16(PR #9, 미병합): `askQuestion`이 서버 호출 전에 로컬 검색을 수행하고 근거를 `ChatMessage.evidence`에 담는다. 로컬 검색이 실패하거나 chunk가 없으면 서버를 호출하지 않는다 |
| 논문 Chunk 검색 | Needs Verification | retrieval/localSearch.ts, chatStore.svelte.ts | **PR #8(병합)에서 로컬 검색을 만들고 PR #9(미병합)에서 서버 호출 전에 `askQuestion`에 연결**: Trail 범위 chunk를 IndexedDB에서 읽어 로컬 Dense(multilingual-e5-small q8, `query: `/`passage: ` 접두어)로 상위 5개를 찾고 서버 계약 v1로 전송한다. 목록 UI에는 서버로 보낸 근거 ID를 표시한다. 검색 범위는 임시로 `trailNodes` 전체(D-6 확정 연결 기준은 미구현). 임베딩 캐시는 메모리뿐. 실제 Chrome에서 합성 논문으로만 확인(실험 결과 C, D) |
| 검색 결과 → LLM Context 구성 | Needs Verification | chatPayload.ts | **PR #9(미병합)**: 승인된 필드만 담는 순수 함수(테스트 5건). 본문은 공백만 정리하고 한도(8,000자·10건)를 넘으면 자른다. 수식 이중 추출(KI-14)은 정제하지 않음 |
| 근거 기반 답변 생성 | In Progress | server/app/prompt.py, generator.py | **PR #9(미병합)**: 서버 프롬프트가 직접 근거와 해석 구분, 근거 부족 시 부족 답변, 저자 의도 단정 금지, 서지정보 외 내용은 "배경지식:" 표시, 근거 속 지시문 무시를 요구한다(문구·구조만 테스트). **실제 LLM 제공자가 없어 스텁 생성기만 있고 모델이 정책을 따르는지는 미검증** |

### Retrieval (PR #7 병합, `progressed`)

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| Retriever 인터페이스 (질의·결과 객체, 전략 이름·소요 시간·단계별 후보 기록) | Needs Verification | retrieval/types.ts | 단위 테스트 통과. 호출 측 미연결. 검색 범위는 호출 측이 chunk 목록으로 지정 |
| BM25 기준선, Passthrough | Needs Verification | retrieval/bm25.ts, passthrough.ts | 손으로 계산한 점수와 일치. **합성 chunk로만 확인**, 실제 논문 미검증. k1/b는 튜닝하지 않은 기본값 |
| Dense (어댑터 + 임베딩 캐시) | Needs Verification | retrieval/dense.ts | 모델 구현 없음(주입 방식). 장난감 임베더로만 테스트. 저장소는 메모리 구현뿐 |
| Hybrid(RRF) / Reranking (어댑터) | Needs Verification | retrieval/fusion.ts, rerank.ts | 재정렬 모델 구현 없음. 합성 점수 함수로만 테스트 |
| 평가 지표와 실행 루프 | Needs Verification | retrieval/evaluation.ts | Recall@K, Precision@K, MRR, NDCG@K, 지연시간. 공식 평가 데이터셋(질문·Gold Evidence)은 아직 없음(`claude/wip`에 AI가 만든 21문항 임시 세트가 있으나 검수 전). 메모리·모델 실행 비용은 이 모듈이 측정하지 않음 |
| TransformersEmbedder (**PR #8, 병합됨**) | Needs Verification | retrieval/transformersEmbedder.ts | `Embedder` 구현(Transformers.js, multilingual-e5-small q8, mean pooling + L2). `index.ts`에서 export하지 않음. Node와 확장 페이지(headless Chrome)에서 실행 확인. 모델 허브가 막혀 있어 npm 패키지 `dsh-plugin-discover-model@0.1.0`(제3자가 재배포한 `Xenova/multilingual-e5-small` q8 ONNX, README의 SHA-256과 일치)을 로컬 경로로 사용했다. 이 재배포본은 출처가 공식이 아니므로 제품에는 쓰지 않고, 쓴다면 공식 허브에서 받는다. Embedder 자체의 단위 테스트는 없다. PR #8에서 `wasmPaths`(확장 안 ORT wasm 경로, 기본값은 jsdelivr CDN)와 `useWasmCache=false`(blob URL import는 MV3 CSP가 막음), `useBrowserCache=false`를 추가했다. 2026-11-16: 허브 원본 파일과 바이트 동일함을 확인하고 저장소 밖 사본에서 동작을 확인했다(실험 결과 B) 실제 Chrome 확인은 "실험 결과 C" |
| **실제 논문 Dense 실험 (`claude/wip`)** | Needs Verification | experiments/aiayn-*.ts(wip) | 아래 "실험 결과 A" 참고. 논문 1편, 질문 21개(AI 작성·미검수 라벨). 일반화 금지 |
| **한국어 질문 한계 (확인됨)** | Open | retrieval/tokenizer.ts, bm25.ts | `/[\p{L}\p{N}]+/u`가 한글 조사를 영단어에 붙여 한 토큰으로 만든다(`"Transformer의"`). 영어 chunk 대상 BM25는 한국어 질문 4종에서 0건(영어 용어만 띄어 쓴 질문만 1건). 0점 chunk는 제외하므로 후보 풀이 비고 재정렬도 불가능. 스크립트 경계 분리와 다국어 1단계(Dense) 필요. **경계 분리는 PR #8(56ad064, 병합됨)에서 `claude/dev`로 옮겼다(테스트 포함). 한국어만 쓴 질문은 BM25로 여전히 0건이다.** `claude/wip` e8ecc22의 실제 논문 실험에서 다국어 Dense가 한국어만 쓴 질문에 후보를 만들었다(R@5 0.86). 단, 소규모·미검수 라벨 기준 |

#### 실험 결과 A: 실제 논문 1편, BM25 vs Dense vs Hybrid (`claude/wip` e8ecc22, 2026-11-11)

**조건과 한계 (먼저 읽을 것)**
- 대상: "Attention Is All You Need"(arXiv 1706.03762). 확장 프로그램의 실제 추출기를 저장된 arXiv HTML에 돌려 만든 chunk 66개(인용 76건 전부 매칭, 오류 0). 본문은 저장소에 커밋하지 않음.
- 질문 21개 × 변형 3종(영어 / 한국어 문장+영어 용어 / 한글만). **질문과 정답 라벨은 AI(Claude)가 chunk를 읽고 작성했고 사람 검수를 받지 않았다.** 영어 질문은 정답 문단과 다른 표현으로 풀어 썼지만, 어휘가 겹치는 편향(특히 BM25에 유리)을 배제하지 못했다. 논문 1편·질문 21개라 작은 차이는 우연과 구분되지 않는다. docs/03의 평가 데이터셋을 대체하지 않으며 제품 성능 주장에 쓸 수 없다.
- 모델: multilingual-e5-small, q8 양자화, 접두어 `query: ` / `passage: `. BM25는 wip의 개선 토크나이저(한글/영문 경계 분리) 사용, k1/b 기본값. Hybrid는 RRF.
- 정답 chunk는 질문당 1~2개(총 25개, 평균 약 1.2개).

**검색 품질 (Node, onnxruntime-node)**

| 질문 | 전략 | Recall@1 | Recall@5 | Recall@10 | MRR | NDCG@5 |
|---|---|---|---|---|---|---|
| 영어 | BM25 | 0.62 | 0.83 | 0.88 | 0.77 | 0.78 |
| 영어 | Dense | 0.76 | 0.95 | 1.00 | 0.89 | 0.88 |
| 영어 | Hybrid | 0.67 | 0.88 | 0.90 | 0.80 | 0.80 |
| 한국어+영어 용어 | BM25 | 0.43 | 0.95 | 0.95 | 0.63 | 0.71 |
| 한국어+영어 용어 | Dense | 0.60 | 0.98 | 1.00 | 0.81 | 0.83 |
| 한국어+영어 용어 | Hybrid | 0.55 | 0.98 | 1.00 | 0.77 | 0.82 |
| 한국어만 | BM25 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 (후보 0개 21/21) |
| 한국어만 | Dense | 0.62 | 0.86 | 0.88 | 0.75 | 0.76 |
| 한국어만 | Hybrid | 0.62 | 0.86 | 0.88 | 0.75 | 0.76 (BM25가 비어 Dense와 동일) |

- 관찰: 이 세트에서는 세 변형 모두 Dense가 BM25 이상이었다. Hybrid(RRF)는 Dense보다 낫지 않았다(영어 R@5 0.88 vs 0.95). 표본이 작아 "Hybrid가 열등하다"고 결론내지 않는다. 한국어만 쓴 질문은 BM25가 후보를 못 만들고 Dense는 만든다. Dense가 약한 질문은 en: q06(optimizer), q09(path length), ko: q02(√d_k 스케일링 이유), q04(위치 인코딩 이유)였다.
- 한영 혼합 질문에서 BM25 R@5(0.95)가 영어 질문(0.83)보다 높은 것은 영어 질문의 풀어쓴 표현 때문일 수 있으며, 한국어가 BM25에 유리하다는 뜻이 아니다.

**실행 환경 확인 (확장 페이지, headless Chrome for Testing 153, 2코어 샌드박스, wasm)**
- 프로브용 별도 MV3 확장(프로젝트 확장이 아님)의 확장 페이지에서 모델 로드, 66 chunk 임베딩, 검색이 동작했다. 검색 품질은 Node 결과와 같거나(한국어만 R@5 0.86) 근사(한영 혼합 1.00 vs 0.98)했다.
- **MV3 기본 CSP(`script-src 'self'`)에서는 wasm 컴파일이 차단된다.** `content_security_policy.extension_pages`에 `'wasm-unsafe-eval'`을 명시해야 동작한다. (이전에 "기본 CSP에 포함돼 있다"고 말한 것은 틀렸다.) 현재 프로젝트 `manifest.json`에는 CSP가 없으므로 사이드패널에서 모델을 돌리려면 manifest 변경이 필요하며, D-10(`offscreen`)에는 없던 변경이라 별도 승인을 받았다(**D-11 승인됨**). 사이드패널 자체(`side_panel` 페이지)에서 실행하는 경우는 확장 페이지와 같은 CSP를 받지만, 실제 사이드패널 UI에서의 실행은 확인하지 못했다(headless에서 열 수 없음). `offscreen`은 필요 여부를 시험하지 않았다.

| 항목 | 단일 스레드 wasm | 2스레드(cross-origin isolation 활성) | Node CPU(참고) |
|---|---|---|---|
| 모델 로드 | 3.7~4.2 s | 3.5 s | 1.1 s |
| chunk 66개 임베딩(캐시 없음) | 21.4 s (≈325 ms/chunk) | 14.1 s (≈213 ms/chunk) | 4.3 s (≈65 ms/chunk) |
| 질의 1건 | ≈25~30 ms | ≈21 ms | ≈5 ms(검색 전체) |
| 확장 렌더러 프로세스 RSS | ≈784 MB | ≈789 MB | 프로세스 656 MB |
| JS 힙 | 269 MB | 269 MB | - |

- 위 값은 이 샌드박스의 2코어 CPU 기준이다. 사용자 PC에서는 달라진다. chunk 임베딩은 논문당 1회 비용이며 IndexedDB 영속 캐시가 없으면(현재 메모리 저장소뿐) 사이드패널을 닫을 때마다 다시 든다. 66 chunk 논문 기준 14~21초이므로 chunk 수가 많은 논문은 비례해 늘어난다.
- 스레드를 쓰려면 manifest에 `cross_origin_embedder_policy` / `cross_origin_opener_policy`를 추가해야 하며 이것도 manifest 변경이다(D-11 승인됨). 이득은 이 환경에서 약 1.5배였다.
- 메모리: 모델이 q8 118 MB인데 렌더러가 약 780 MB를 쓴다(다국어 어휘 임베딩이 크고, 가중치 복사본과 wasm 힙이 겹침). 데스크톱 Chrome에서는 가능한 수준이지만 가볍지는 않다. 이 값은 모델을 로드한 시점의 프로세스 전체 RSS이며 모델 몫만 분리한 값이 아니다.
- 실제 CRXJS 빌드에 임시로 임베더를 import해 확인(되돌림): 빌드 성공, 사이드패널 JS 약 619 KB(gzip 186 KB), ORT wasm 26.9 MB(gzip 6.8 MB)가 별도 asset으로 생성. 모델 가중치 118 MB는 번들에 포함되지 않으며, 확장에 포함하기로 했다(D-12). 이 빌드를 확장에 로드해 실제 사이드패널에서 실행하는 것까지는 확인하지 못했다.
- 재정렬(cross-encoder) 모델의 메모리·지연은 측정하지 못했다(모델 확보 경로 미확인).

**부수 발견 (KI-14)**: 추출된 chunk 66개 중 21개(32%)의 텍스트에 수식이 "렌더링 글자 + LaTeX 대체 텍스트"로 이중 포함된다(예: `hth_{t}`, `ht−1h_{t-1}`, `dkd_{k}`). 위 평가는 이 노이즈가 섞인 텍스트에서 나온 결과다.

#### 실험 결과 B: 허브 원본 파일 검증과 fp32 대 q8 비교 (2026-11-16)

**조건과 한계 (먼저 읽을 것)**
- 사용자가 허브(`Xenova/multilingual-e5-small`)에서 받아 업로드한 파일로 검증했다. 실행은 저장소 밖 사본(`claude/wip` e8ecc22를 `git archive`로 내보내 `npm ci --ignore-scripts`, 사본에서 `npm test` 37건 통과)에서 했고 저장소에는 커밋하지 않았다. 사본에서 만든 `experiments/e5-official-check.ts`와 `e5-compare.mjs`는 `claude/wip`에 없다.
- **실험 결과 A(실제 논문)는 재현하지 못했다.** `chunks.json`과 저장한 arXiv HTML이 작업 환경에 없고 arXiv에 접속할 수 없었다(HTTP 000). 재현하려면 저장 HTML(또는 `chunks.json`)이 다시 필요하다.
- 아래 비교 입력은 Claude가 직접 쓴 일반 문장 passage 8개와 질문 8개(영어 3, 한영 혼합 1, 한국어 4)다. 검색 성능 평가가 아니라 기능 확인과 양자화 일관성 확인용이며 실험 결과 A보다도 작다. 순위 차이를 성능 차이로 해석하지 않는다.

**파일과 해시 (사용자 제공 값과 `sha256sum` 결과가 일치)**

| 파일 | 크기(B) | SHA-256 |
|---|---|---|
| onnx/model_quantized.onnx (q8) | 118,308,185 | f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193 |
| onnx/model.onnx (fp32) | 470,268,533 | 4aa845c27760e06e9a686b9d8b5d440eae4b6612cd09e5b522b716d3941f77ff |
| tokenizer.json | 17,082,730 | 0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39 |
| config.json | 658 | cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1 |
| tokenizer_config.json | 443 | a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b |
| special_tokens_map.json | 167 | d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7 |

- 허브 Xet hash는 사용자가 제공했다(q8 `6be7a990…58c39a`, fp32 `d41b5c75…4170dc`). Xet hash는 이 환경에서 계산하지 못해 검증하지 않았다.
- q8, tokenizer, config 등 5개 파일의 해시가 npm `dsh-plugin-discover-model@0.1.0` README의 기재값과 일치하고, 그 패키지의 `model_quantized.onnx`를 직접 해시한 값도 같다. **실험 결과 A에 쓴 모델 바이트는 허브 파일과 동일하다.** fp32는 그 패키지에 없어 대조하지 못했다. 패키지의 `LICENSE`(MIT)는 패키지 코드의 것이며 모델 라이선스가 아니다.
- **모델 라이선스는 확인하지 못했다.** 허브 모델 카드의 라이선스 문구를 사용자가 확인해야 한다(D-12 후속).

**동작 확인 (Node v22.23.4, onnxruntime-node 1.30.0, `@huggingface/transformers` 4.3.2(`npm ci` 설치본), 2코어 CPU)**
- 허브 원본 q8로 `TransformersEmbedder`(로컬 경로, 원격 접근 끔)가 로드되고, dim 384, L2 노름 1.0000이며, 같은 입력을 두 번 임베딩한 결과가 완전히 같았다.

**q8 대 fp32 (같은 입력)**
- 코사인 유사도: passage 최소 0.9956, 평균 0.9961. query 최소 0.9940, 평균 0.9956(영어 0.9964, 한영 혼합 0.9956, 한국어 0.9949).
- passage 8개의 전체 순서가 같은 질문은 2/8이다. 정답 passage의 순위는 7개 질문에서 같았고, 질문 1개(한국어)만 q8 1위, fp32 2위였다. 정답이 1위인 질문은 q8 7/8, fp32 6/8이다. n=8이라 q8이 낫다는 뜻이 아니다.

| dtype | 로드(ms) | 임베딩 16개 첫 호출(ms) | 두 번째 호출(ms) | RSS 로드 전→후→임베딩 후(MB) |
|---|---|---|---|---|
| q8 | 1,411 | 280 | 203 | 108→537→557 |
| fp32 | 2,946 | 562 | 365 | 108→931→955 |

- 해석: 이 실험은 q8을 쓰기로 한 결정(D-12, 118 MB)을 뒤집을 근거를 내지 않았다. fp32는 파일이 470 MB이고 로드 시간과 메모리가 약 2배라 확장 배포에 불리하다. 다만 실제 논문 chunk에서 q8과 fp32의 검색 품질 차이는 측정하지 않았다. 지연시간과 메모리는 Node CPU 값이며 브라우저(wasm) 값이 아니다.

#### 실험 결과 C: 빌드한 확장을 실제 Chrome에 로드한 검증 (2026-11-16, 합성 논문, `claude/dev` 6578f26 기준)

**방법**: 저장소 복사본(저장소 밖)에서 `side_panel` 경로를 하네스 페이지로 바꿔 빌드했다. 하네스는 `ChatPanel`을 마운트하고 직접 작성한 6개 chunk(Introduction 2, Model Architecture 2, Training 2) 논문을 주입한다. Playwright로 Chrome(headless=new)에 확장을 로드하고 일반 탭에서 확장 페이지를 열어 한국어 질문을 입력했다. 서버 요청은 가로채서 본문을 기록했다. 하네스와 스크립트는 저장소에 두지 않았다(재현하려면 다시 작성해야 함).

| 항목 | 결과 |
|---|---|
| `crossOriginIsolated`, `SharedArrayBuffer` | true, 사용 가능(COOP/COEP 적용 확인) |
| 콘솔 오류·CSP 위반 | 0건 |
| 확장 밖으로 나간 요청 | 0건(서버 stub 제외). 로드된 파일: 모델 4종(`config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model_quantized.onnx`. `special_tokens_map.json`은 요청되지 않음), `ort-wasm-simd-threaded` mjs/wasm(plain). asyncify wasm은 요청되지 않음 |
| 한국어 질문 3개의 1순위 | 3/3이 의도한 chunk(어텐션 → Intro p2, 데이터셋 → Training p5, 잔차 연결 → Architecture p4). **6개 chunk라 우연 일치 가능성이 크며 검색 성능 근거로 쓰지 않는다** |
| 점수 분포 | 코사인 0.71~0.78 구간에 몰림(1순위와 5순위 차이 0.03~0.06) → 절대 임계값으로 관련 없음을 가르기 어렵다(D-7 입력) |
| 지연(샌드박스 헤드리스 Chrome) | 첫 질문 약 3.6초(모델 로드 + chunk 6개 임베딩 + 질의), 이후 약 0.1초 |
| 서버 요청 본문 | `tabId`, `doi`, `prompt`, `url`, `title`만. chunk·근거 미포함(API 계약·전송 범위 불변) |
| 모델 파일을 지운 빌드 | "로컬 검색에 실패했습니다" 표시, 서버 요청 0건 |

**한계**: 일반 탭의 확장 페이지이며 `chrome.sidePanel`이 아니다. 실제 arXiv 파싱 경로(content script, `harvestArxivContext`)를 거치지 않았다. COEP가 실제 OpenAlex·서버 CORS fetch에 주는 영향은 확인하지 못했다(네트워크 접근 불가). "근거 부족" 분기와 `vite dev` 경로는 실행하지 않았다. 멀티스레드가 실제로 쓰였는지는 측정하지 않았다.

#### 실험 결과 D: 새 서버와 프론트엔드 end-to-end (2026-11-16, 합성 논문, `claude/dev` 658ada7 기준, PR #9에 포함)

**방법**: 실험 결과 C의 하네스를 최신 코드로 다시 빌드하고(참고문헌 `bib.bib3`에 일부러 `rawText`, URL, DOI를 넣어 누출 여부를 확인), `server/`를 실제 uvicorn으로 띄워(`GENERATOR=stub`, `ALLOWED_ORIGINS=chrome-extension://<ID>`) Playwright로 Chrome에서 질문 4개를 입력했다. 중간에 서버를 재시작했고 페이지를 새로고침했다. 하네스와 스크립트는 저장소에 없다.

| 항목 | 결과 |
|---|---|
| 요청 본문 키 | 최상위 `conversationId`, `question`, `evidence`, `references`뿐. 근거 필드 `chunkId`, `evidenceId`, `paperId`, `referenceIds`, `sectionHeading`, `text`뿐 |
| 누출 검사 | `rawText`, 외부 URL, DOI, 점수, rank가 요청 본문에 없음 |
| 참고문헌 | 근거가 인용한 `bib.bib3`의 `{paperId, refKey, label, title, authors, year}`만 전송(저자 4명 그대로, 한도 50) |
| 근거 ID | 같은 대화 안에서 `T1E1…`, `T2E1…`, `T3E1…`로 순번 증가. 새로고침(새 conversationId) 후 `T1E1`부터 다시 시작 |
| 응답 | 스텁이 받은 근거 ID를 그대로 나열. UI 근거 목록의 ID와 일치 |
| 서버 재시작 후 | 401 → `/v1/session` 재발급 → 재시도로 성공(콘솔의 401 한 건이 유일한 오류) |
| 새로고침 후 | 저장된 토큰을 재사용하고 `/v1/session` 재발급 없음 |
| CORS/COEP | `crossOriginIsolated=true`인 확장 페이지에서 서버로의 CORS fetch 동작. CORP 헤더 불필요 |
| 서버 로그 | uvicorn 로그에 질문·근거 본문 없음(요청 줄만). 단위 테스트에서도 확인 |

**한계**: 실제 LLM이 아니라 스텁이라 답변 내용·품질은 검증하지 못했다. 합성 6 chunk, 일반 탭의 확장 페이지. 이력의 LLM 입력 포함은 서버 단위 테스트에서만 확인했다(스텁이 이력을 쓰지 않음). 실제 사이드패널, 장시간 스트리밍, 동시 요청, 서버 오류 이벤트의 UI 표시는 실행하지 않았다.

### Backend (Discarded, D-1 / D-2)

| 항목 | 상태 | 근거 파일 | 비고 |
|---|---|---|---|
| FastAPI RAG 서버 + LangGraph 파이프라인 | Discarded | backend/server.py, graph_pipeline.py | `backend/`는 2026-11-16 삭제(PR #9, adbf679) |
| 전역 그래프·벡터 검색 (FAISS, Kùzu, DuckDB) | Discarded | backend/db.py, hybrid_path_mixin.py (scripts/*는 삭제됨) | `scripts/`는 2026-11-16 삭제(PR #8 병합, 910a837, 별도 커밋). `backend/`는 2026-11-16 삭제(PR #9, adbf679, 별도 커밋) |
| 서버 측 본문 수집 | Discarded | backend/paper_parser.py | 00 §3.2 방향과 충돌했던 항목. `backend/` 삭제로 코드도 사라짐(PR #9) |

## 4. In Progress

- 메타데이터 저장 범위 확대 (authors, abstract, date)

(Retriever 인터페이스와 전략 구현은 PR #7로 `progressed`에 병합되었다. 그 외 구현 작업은 시작되지 않았다. 위는 부분 구현 상태를 뜻한다.)

## 5. Planned

### 신규 생성 서버 (D-3, D-4, D-5, D-13~D-15)
- (구현됨, PR #9: `server/`) 익명 토큰 발급, 대화 저장(메모리), `/v1/chat` SSE, 근거 기반 프롬프트, CORS 환경변수
- (구현됨, PR #9) OpenAI 호환 LLM 어댑터(`GENERATOR=openai`, 모델 `openai/gpt-oss-120b` 유지, 기본 엔드포인트 Groq). 로컬 가짜 서버로만 검증했고 **실제 제공자는 호출하지 않았다**. 제공자 비용·한도는 미확인(D-16)
- (구현됨, PR #9) 이력 길이는 글자 예산(`MAX_HISTORY_CHARS` 6000)과 턴 상한(20)으로 제한(D-17, 임시 값). 롤링 요약과 유휴 TTL은 제안 단계
- 대화 저장소 영속화, 보존 기간·삭제 정책, 삭제 API
- 세션 토큰 남용 방지(rate limit), 요청 크기 제한(프록시 단계 포함)
- 호스팅 결정. PROPOSED: `server/hosting/`로 분리해 교체 가능하게 하고 원래 방식(로컬 서버 + cloudflared 터널)을 기본 후보로 둔다(PR #9). quick tunnel은 실행마다 주소가 바뀌어 `VITE_API_BASE_URL` 재빌드가 필요하다
- 근거 원문 위치로 이동하는 UI: 답변의 `[근거ID]`를 `paperId#chunkId`로 연결

### Local Reading Trail (D-6, D-8)
- Trail 데이터 모델(trailId, nodes, status)과 IndexedDB `trails` store (현재 in-memory, DB v4 예정)
- 페이지 단위 Trail 생성, 탭 ↔ Trail 매핑과 탭 전환 시 복원 (현재 싱글턴 store)
- 상단 Trail 이력 패널, "새 연결" 버튼 (현재는 "New Trail" 버튼과 단순 breadcrumb만 있음)
- 임시(tentative) → 확정(confirmed) 연결 전환: 이력 진입, 참고문헌 링크, 답변 말미 링크는 임시 연결, 첫 prompt 제출 시 확정
- 링크 클릭 시 `referredFrom` 이동 의도 기록 (현재 단순 `<a>`)
- 방문·이동·인용 관계 구분, 논문 제거 수단
- 개인화된 검색 Context 구성 (범위: 현재 페이지 + 활성 Trail의 confirmed 노드)
- 로그인 동기화: 이번 단계 제외 (UUID, updatedAt만 선반영)

### Retrieval
- (구현·병합됨, PR #7. 호출 측 연결은 아래 "Context Builder와 `chatStore` 연결" 항목) Retriever 인터페이스, BM25 기준선, Hybrid/Reranking 결합, 평가 지표
- 평가 데이터셋(질문, Gold Evidence) 설계와 구축 (docs/03 §4)
- (`Embedder` 구현은 PR #8(병합)에서 완료: TransformersEmbedder) IndexedDB `EmbeddingStore` (저장 정책 결정 후)
- 재정렬(Decision) 모델 선택 후 `Reranker` 구현
- `TrailChunk`에 parserVersion 추가, Trail 관계를 반영한 검색(Relation-aware)
- (로컬 검색의 `chatStore` 연결은 PR #8(병합)에서 완료) Context Builder: 검색 결과를 서버로 보내는 부분은 서버 API 계약 승인 후

### Evidence-grounded Generation
- 인용 문맥 기반 근거 수집
- 근거 출처·위치 표시 (chunkId → 원문 위치)
- 직접 근거와 모델 추론 구분, 불확실성 표현

### Trail 미포함 후보 안내 (D-7)
- 질문 관련 chunk의 인용 언급을 참고문헌에 집계해 후보 점수 산출 (chunk ↔ referenceIds 연결은 PR #6에서 준비됨)
- 후보 필터: Trail 미포함 + arXiv HTML로 열 수 있는 것
- 링크는 프론트엔드가 생성해 답변 하단에 표시 (LLM은 링크를 생성하지 않음)

### 데이터 모델 (PR #6 이후 남은 항목)
- 본문 첫 등장 인용 순서(`referenceOrder`, 04 §3.2)
- 참고문헌 DOI(`10.48550/arxiv.*`)에서 arXivId 유도 (KI-11)
- (구현됨, PR #9) 레거시 캐시 정리(KI-12, KI-13, D-18)

## 6. Known Issues

| ID | 내용 | 상태 | 비고 |
|---|---|---|---|
| KI-1 | `doi`가 항상 null로 전송됨 (ChatPanel → registerPaper) | Resolved (PR #9 미병합) | 새 계약에서 `doi`를 보내지 않는다 |
| KI-2 | `chrome.storage.local["trail_*"]`가 쓰기 전용이며, 쿼터 초과 시 파싱 실패로 전파됨 | Resolved (PR #6 병합) | 쓰기 코드 제거. 정적 확인만 수행. 기존 `trail_*` 항목은 남음 (KI-13) |
| KI-3 | paperId 버전 접미사 불일치 (`v2` 포함 vs 참고문헌 arxivId는 제거) | Resolved (PR #6 병합) | 정규화 단위 테스트와 합성 fixture 확인. 브라우저 실행 미확인. 기존 버전 접미사 키 레코드는 고아가 됨 (KI-12) |
| KI-4 | 서버 CORS / `host_permissions` 미확인. 터널 URL 하드코딩 | Resolved (PR #9 미병합, 제한적) | 하드코딩은 PR #6에서 제거. 새 서버가 `ALLOWED_ORIGINS`로 확장 출처를 허용하고 manifest `host_permissions`는 바꾸지 않는다. 일반 탭의 확장 페이지에서 CORS fetch 동작 확인(실험 결과 D). 실제 사이드패널·배포 서버에서는 미확인 |
| KI-5 | `resetTrail`이 tabId를 갱신하지 않아 서버 대화 기록이 이어짐 | Resolved (PR #9 미병합) | `conversationId`(UUID)를 Trail마다 만들고 `resetTrail`에서 재발급. 이전에는 tabId를 썼으며 새 계약에서 제거. 새로고침 시 새 conversationId가 되는 것은 확인(Trail 영속화는 D-6 구현 때) |
| KI-6 | UI 문구가 미구현인 Trail 검색을 안내함 | Resolved (PR #6 병합) | 상태 배지·환영·이동 안내 문구 정정, 미사용 `FALLBACK` 상태 제거. 정적 확인만 수행(UI 미확인) |
| KI-7 | 서버 본문 스크래핑(paper_parser)이 00 §3.2 방향과 충돌 | Resolved (PR #9 미병합) | 폐기 결정됨(D-2). `backend/` 삭제(PR #9, adbf679)로 해소. 새 서버는 스크래핑하지 않는다 |
| KI-8 | 프롬프트가 근거 밖 해설을 허용하고, `reference_titles`와 `has_full_text`를 설정하지 않음 | Resolved (새 서버, 제한적) | 새 서버 프롬프트로 대체. 정책 문구는 테스트했으나 실제 LLM이 따르는지는 미검증 |
| KI-9 | `useTrailStore.ts` 미사용(React 의존), `TrailNode`·`RagStatus` 중복 정의 | Resolved (PR #9 미병합) | 2026-11-16 삭제 승인에 따라 `useTrailStore.ts`와 `zustand`를 삭제했다(587e801, 07b61c9). `types/index.ts`의 `TrailSession`·`TrailNode`는 이제 미사용이라 남아 있다(후속 정리 후보). 아래는 삭제 전 확인 기록:  2026-11-11 grep 확인: `useTrailStore`를 import하는 곳이 없고 `zustand` 의존성은 이 파일만 사용한다. `types/index.ts`의 `TrailNode`·`TrailSession`도 이 파일이 쓰며, `chatStore`는 별도의 `TrailNode`를 정의한다. 삭제하면 `package-lock.json` 변경이 동반된다 |
| KI-10 | `scripts/11`이 `db.py`에 없는 `server.db`, `cloud_embedder`를 참조 | Resolved (PR #8 병합) | `scripts/` 삭제로 해소 |
| KI-11 | OpenAlex 해소 결과가 `arxivId`를 채우지 않고 `externalLink`는 oa_url/DOI를 우선함. arXiv HTML 링크를 만들려면 DOI(`10.48550/arxiv.*`)에서 ID를 유도해야 함 | Open | D-7 선행 조건 |
| KI-12 | 구버전이 만든 `papers` 레코드 중 버전 접미사 키(`2401.12345v2`)는 정규 paperId로 조회되지 않아 고아가 됨 | Resolved (PR #9 미병합) | 2026-11-16 삭제 승인. 확장 시작 시 한 번 정리하는 루틴을 추가했다(2e78547, D-18). 실제 Chrome 하니스에서 시드 데이터로 삭제 범위와 재실행 무동작을 확인했고 실제 사이드패널에서는 확인하지 않았다 |
| KI-13 | 구버전이 `chrome.storage.local`에 쓴 `trail_*` 항목이 남음 | Resolved (PR #9 미병합) | KI-12와 같은 루틴이 `trail_*`를 삭제한다. 확인 범위도 같다 |
| KI-14 | 수식이 chunk 텍스트에 "렌더링 글자 + LaTeX 대체 텍스트"로 이중 추출됨 (예: `hth_{t}`, `dkd_{k}`). 실제 논문(1706.03762)에서 chunk 66개 중 21개(32%) | Open (`claude/wip` 실험에서 발견) | `arxivParser.ts`가 `p.ltx_p`의 `textContent`를 그대로 쓰기 때문으로 추정(원인은 미확인). 검색(BM25·Dense) 입력과 LLM에 보낼 근거 텍스트 모두에 노이즈. 수정은 파서 변경이므로 실제 논문 몇 편으로 수식 처리 방식을 정한 뒤 별도 PR 권장 |
| KI-15 | 추적되는 0바이트 빈 파일: `README.md`, `frontend/src/lib/chat/trailChat` | Open (`trailChat` 부분은 Resolved, PR #9 미병합) | `README.md`는 제출 필수 산출물이라 작성이 필요하다(아직 0바이트). `trailChat`은 2026-11-16 삭제 승인에 따라 삭제했다(587e801) |
| KI-16 | 빌드 산출물에 쓰이지 않는 asyncify ORT wasm(약 27 MB)이 함께 들어가 wasm이 약 41 MB다. 번들 `sidepanel` 청크는 약 620 kB로 코드 분할 없음 | Open (2026-11-16) | 실제 Chrome에서 plain wasm만 요청됨을 확인. 제거는 빌드 설정 변경이므로 별도 검토 |
| KI-17 | 검색 범위가 `trailNodes` 전체이고 Dense에 임계값이 없다. 근거가 약해도 상위 5개가 서버로 간다 | Open (2026-11-16) | D-6 확정 연결 기준, D-7 임계값에 의존. 로컬 근거가 서버 답변에 쓰이지 않던 부분은 서버 계약 v1 연결로 해소(스텁 생성기 한정) |
| KI-18 | 새 서버 저장소는 메모리 구현이라 재시작 시 토큰과 대화 이력이 사라진다. 토큰 발급·요청 크기·레이트 리밋 남용 방지가 없고 한도 값(근거 10건, 8,000자, 이력 글자 예산 등)은 튜닝하지 않은 임시 값이다 | Open (2026-11-16, PR #9) | 호스팅·보존 정책 결정과 함께 정한다 |
| KI-19 | 서버 프롬프트 효과(직접 근거와 해석 구분, 근거 부족 시 답변)를 검증하지 못했다. 실제 LLM 제공자를 호출해 보지 않았고 평가 데이터셋도 없다(어댑터는 가짜 서버로만 확인) | Open (2026-11-16, PR #9) | 제공자 키가 있는 환경에서 사람이 검수한 질문으로 확인 |

## 7. 확인 필요 항목 (임의 판단하지 않음)

- **D-6 세부 동작 (구현 전 확인)**
  1. 이전 Trail이 여러 개인 논문을 열었을 때 선택 방식 (목록에서 고르기로 가정).
  2. 같은 탭이 다른 논문으로 이동했을 때 이전 논문의 임시 연결 처리. 탭 닫기가 기준이므로 탭 이동 시에는 삭제하지 않고 (tabId, paperId) 단위로 유지하는 안과, 이동 시 정리하는 안이 있다.
  3. 탭 닫기 이벤트가 오지 않는 경우(브라우저 비정상 종료 등)의 정리. 브라우저 시작 시 열려 있는 탭이 없는 임시 연결을 삭제하는 안을 제안한다.
- 대화 이력의 보존 기간(TTL). 전달 이력 길이는 글자 예산으로 임시 제한(D-17)했고 실제 토큰 예산과 모델 컨텍스트 한도는 미검증
- 신규 서버 호스팅 방식(PROPOSED: `server/hosting/`, 원래 방식 cloudflared 터널)과 로그·보존 정책, LLM 제공자 비용·한도 (질문·근거 문단·답변이 서버와 LLM 제공자로 전달된다. 환영 메시지의 고지에 외부 LLM 제공자 전달 가능성을 추가했으며 문구·위치는 검토 필요)
- ~~`scripts/0~11`의 폐기 여부~~ → 2026-11-16 삭제 승인, PR #8(병합, 910a837)에서 삭제
- D-7의 점수 산출 방식 (BM25 우선, 벡터는 임베딩 실행 위치 결정 후), 임계값, k. 임계값은 기준선 실험 후 정한다
- arXiv HTML 버전이 없는 논문의 후보 처리 방식 (HTML 제공 범위는 미확인)
- RQ2 조건 B(인용 문장 + 인용 대상 초록)의 처리: 초록 출처가 없어져 제품 흐름으로는 불가. 제외할지 오프라인 수동 실험으로 둘지 결정 필요 (연구 설계 변경이므로 사용자 승인 사항, 03은 미수정)
- ~~임베딩 실행 위치(브라우저 vs 서버)~~ → 브라우저 로컬 실행으로 결정(D-10). 남은 것은 실제 사이드패널·`offscreen` 확인
- Chrome 사이드패널을 닫았다 열 때 in-memory 상태 유지 여부 (미확인)
- PR #6 반영본을 사용자가 확인한 범위(대상 논문, v2 캐시가 있는 프로필의 v3 업그레이드, `VITE_API_BASE_URL` 설정과 서버 호출)
- 모델 가중치의 공식 출처 파일 확보와 라이선스·해시 확인(D-12 후속. **2026-11-16: 파일 확보와 해시 확인은 완료. 모델 MIT는 허브 표기로 확인, 고지문은 PR #9에서 패키지에 포함했으나 저작권자 줄은 미확인**). 확장 배포 크기 약 145 MB 증가가 괜찮은지, 사이드패널 UI에서 실제 실행되는지(`offscreen` 필요 여부 포함)는 구현 후 확인
- **승인 대기**: 파서 테스트용 개발 의존성(vitest + jsdom) 도입, 임베딩·재정렬 모델 최종 선택(브라우저 실행과 Transformers.js 의존성은 D-10으로 승인됨), 평가 데이터셋 설계(질문 수, 라벨링 기준, 대상 논문), 재정렬 API 사용 시 후보 chunk 전송 범위(미승인)
- **저장소 운영**: 최종 `main` 결합 방식(§9), AI 사용 규정과 커밋 작성자 표시 방식(교수 확인 대기), README 작성(제출 필수. `README.md`는 0바이트 빈 파일로 추적 중, KI-15)
- `manifest.json`의 `content_scripts.matches`에 `https://api.openalex.org/*`가 있음. 용도를 확인하지 못했고 불필요해 보이나 변경하지 않았다
- 실행 검증: 실제 arXiv 논문 샘플의 파싱 결과(수식 텍스트, 참고문헌 파서, 인용 문장 분리, 표·목록 안 인용 비율), 실제 확장 환경에서 CORS 동작과 IndexedDB v3 업그레이드. 합성 fixture 검증은 위 범위를 대체하지 못한다
- **Retriever 연결 순서와 D-9 (2026-11-11 논의, 이전 제안 철회)**: 초기 제안인 "BM25 기준선을 `askQuestion`에 먼저 연결"은 D-9를 반영하지 않았다. `progressed`의 BM25는 한국어만 쓴 질문에서 후보가 0개다(KO-only 합성 12/12, 실제 논문 21/21). `claude/wip`의 문자 체계 경계 분리 토크나이저만으로도 한국어만 쓴 질문은 해결되지 않으며(여전히 0건) Dense가 필요하다. 따라서 토크나이저와 Dense(TransformersEmbedder)를 먼저 `claude/dev`로 옮기고 연결은 그 뒤에 한다. "후보 0개면 Trail 전체 chunk를 상한까지 전송" 같은 폴백은 D-3의 "정제된 chunk" 범위를 벗어나므로 **승인 없이 구현하지 않는다**.
- ~~정제 chunk 전송과 서버 계약~~ → **2026-11-16 승인(D-13, D-14)**: 필드 범위와 서버 미저장을 확정하고 PR #8에 구현했다. 남은 승인 항목: LLM 제공자 비용·한도(모델은 D-16으로 유지 지시), 호스팅, 보존 정책, 서버 의존성 확정(`fastapi`, `uvicorn`, `openai`는 기존 backend와 같은 스택으로 `server/requirements.txt`에 기재)
- **D-11 적용 후 확인 (미검증)**: COOP/COEP는 프로브 확장에서 스레드 임베딩이 도는 것만 확인했다. 실제 사이드패널에서의 영향은 확인하지 못했다. 정적 점검(2026-11-11): 프론트엔드의 외부 리소스 로드는 OpenAlex `fetch`(api.openalex.org, `openAlexClient.ts`) 하나뿐이고 외부 `<img>`·`<iframe>`·폰트·`@import`는 없다. COEP가 이 CORS fetch에 영향을 주는지는 실행해 봐야 안다. `offscreen` 필요 여부도 미검증이다. `claude/dev` PR 본문에 "미검증"으로 적고 실제 사이드패널에서 확인한다. **2026-11-16 갱신(PR #8)**: 일반 탭의 확장 페이지에서는 `crossOriginIsolated=true`, 콘솔 오류 0건, 외부 요청 0건을 확인했다("실험 결과 C"). 실제 `chrome.sidePanel`, OpenAlex·서버 fetch에 대한 COEP 영향, `offscreen` 필요 여부는 여전히 미검증이다(PR 본문에도 "미검증"으로 기재).
- **모델 가중치와 git (2026-11-16 결정: `.gitignore` + 복사 스크립트)**: q8 모델 약 118 MB는 GitHub 단일 파일 100 MB 제한을 넘는 것으로 보인다(이 저장소로 시도해 확인하지는 않았다). 사용자가 `.gitignore` 방식을 선택해 PR #8에 `frontend/public/models/` 제외와 `npm run model:install -- <원본 디렉터리>`(파일별 SHA-256 검증, 불일치 시 아무것도 복사하지 않음. 해시 불일치와 정상 복사 모두 실행 확인)를 넣었다. 남은 것: README(0바이트)에 설치 절차 기록. 라이선스는 2026-11-16 사용자 보고로 원 모델 MIT, Xenova 변환본 저장소는 표기 없음(직접 확인 못함). MIT 고지문 포함 여부는 결정 필요.
- **04 문서 정리**: D-9~D-12를 04 §10에 옮기는 것은 이미 승인된 결정의 문서 정리다. §3.5·3.6·§4의 상태 표기 변경은 현재 코드 대조와 승인 표기를 따른다. 04 안에서 `IN USE`의 정의가 서로 충돌한다: §1은 "현재 코드 또는 실행 환경에서 사용 중인 것으로 확인된 사항", §2 끝은 "대화에서 언급되었다는 뜻이며 저장소의 최신 상태를 보증하지 않는다". 함께 정리해야 한다(프로젝트 Knowledge 사본 기준, 저장소 `docs/04`는 대조하지 않았다). **2026-11-16 갱신: D-9~D-12의 04 §10 반영, D-12 공식 출처 병기, D-2·미해결 목록·§2 Dense 행 갱신은 PR #8(45bc2ce)에서 완료했다. `IN USE` 정의 충돌과 §3.5·3.6·§4 상태 라벨은 승인 항목이라 바꾸지 않았다.**

## 8. Next Steps

제출 마감(11/29)을 고려해 순서를 정한다.

**권장 순서 (사용자 확정 2026-11-16: "진행해")**: (a) `claude/wip` 정리 → `claude/dev` **완료(PR #8, 병합됨)**: 토크나이저, TransformersEmbedder, manifest D-11, 가중치 `.gitignore` 방식. (b) 04 §10 반영 **완료(PR #8)**. (c) 로컬 검색 연결 **완료(PR #8)**, 서버 계약 연결 **완료(PR #9, 미병합)**. (d) 삭제 묶음: `scripts/` **완료(PR #8)**, `backend/`·`useTrailStore.ts`와 `zustand`·`trailChat`·고아 캐시 **완료(PR #9, 미병합)**. 남은 일: PR #9 검토·병합, 실제 사이드패널 확인, 모델 MIT 저작권자 확인, 실제 LLM 제공자로 답변 검증, 호스팅·보존 정책 결정, 평가 데이터셋 설계.

1. PR #6은 병합됨. 사용자가 동작을 확인했다고 보고했으나 범위가 불명확하므로, 실제 arXiv 논문 샘플의 파싱 결과와 KI-4의 CORS / `host_permissions` 확인이 남음. (Retriever PR #7은 병합됨.)
2. 신규 생성 서버: 계약·구현은 PR #9에 있음. 남은 것: 실제 제공자 검증, 영속 저장·보존 정책·삭제 API, 토큰 남용 방지, 호스팅.
3. (선행) `claude/wip`의 토크나이저·TransformersEmbedder와 manifest 변경(D-11)을 `claude/dev`에 정리된 커밋으로 옮겨 PR, 공식 모델 파일 확보(D-12). 이어서 평가 데이터셋(사람이 검수한 질문·Gold Evidence 30~40개 이상, 논문 여러 편의 Trail 포함) 설계와 구축 후 passthrough/BM25 기준선 비교를 먼저 실행(모델 결정 불필요). Context Builder를 만들고 `chatStore`에 연결한다(연결 순서와 전송 승인 조건은 §7 "Retriever 연결 순서와 D-9" 참고). 03의 평가는 논문 결과 장의 핵심 근거이므로 구현과 병행해 설계한다.
4. 생성 연동과 근거 표시 (chunkId → 원문 위치).
5. Trail 영속화와 이력 패널(D-6). `ingestPaper()`를 UI 밖으로 분리하고 `referredFrom`, 제거 수단 추가. DB v4.
6. 후보 안내 카드(D-7) 구현.
7. 파서 테스트 정착(의존성 승인 후), `referenceOrder`, KI-11 해소.
8. ~~삭제 묶음 정리~~ → 2026-11-16 승인, `scripts/`는 PR #8, 나머지(`backend/`, `useTrailStore.ts`와 `zustand`, `trailChat`, 레거시 캐시)는 PR #9에서 별도 커밋으로 처리. `types/index.ts`의 미사용 `TrailSession`·`TrailNode` 정리는 후속 후보.
9. 제출 자료: README, 논문 형식 결과보고서, 사업단 보고서 (실험 결과와 실패 기록 포함).

## 9. Repository & Workflow (2026-11-11)

| 브랜치 | 역할 | 상태 |
|---|---|---|
| `main` | 최종본만 관리 | 현재 빈 Initial Commit 하나(1154993). `progressed`와 공통 조상이 없음 |
| `progressed` | 사용자의 개발 과정 | 기준 브랜치 (18037a9, 코드 PR #7 병합 결과. PR #6 병합 결과 9aedb9f 위의 merge commit) |
| `claude/dev` | Claude의 작업 브랜치. 사용자가 병합 여부를 판단하는 선 | 1c8cf16 (`progressed` f42347e를 병합한 394b695 위 커밋 7개: 7a18352 LLM 어댑터·이력 예산·호스팅 분리, 65d0b61 고지문, adbf679 `backend/` 삭제, 587e801 `useTrailStore`·`trailChat` 삭제, 07b61c9 `zustand` 제거, 2e78547 고아 캐시 정리, 1c8cf16 docs. 그 이전 65160ce·776864e·658ada7은 PR #8 병합 뒤에 쌓인 커밋). PR #8은 e442905로 병합 완료. **PR #9(열림)로 제출**, merge commit 병합 대기. force push 하지 않음 |
| `claude/wip` | Claude의 시도·실험용 브랜치 (2026-11-11 신설) | e8ecc22 (`claude/dev` 1577b42 위에 실험 커밋 2개: 93e3456 토크나이저 문자 체계 분리·합성 한영 BM25 실험, e8ecc22 `@huggingface/transformers` 추가·TransformersEmbedder·실제 논문 평가 스크립트). `npm test` 37건, `npm run build` 통과. PR 대상 아님. **이 브랜치 한정 `--force-with-lease` 사전 승인**. 확정된 변경은 2026-11-16 정리된 커밋으로 `claude/dev`에 옮겼다(토크나이저, 임베더, 의존성). `experiments/*`는 옮기지 않았다. wip 자체는 e8ecc22 그대로이며, PR #8 병합 후 새 시도를 시작할 때 `claude/dev` 끝에서 다시 만든다(`--force-with-lease` 사전 승인 범위). 내용은 검증 완료로 보고하지 않는다 |
| `claude/docs` | 문서 PR용 임시 브랜치 | PR #4 병합 완료. 삭제 가능 (삭제는 사용자 조치) |
| `experiment/api-test` | 보류 | `main`에서 갈라진 별도 이력 |

- `claude/wip`: 확정 전 시도(스파이크, 모델·성능 측정, 대안 비교)를 병합 판단선과 분리해 보관한다. 세션이 끊겨도 이어갈 수 있도록 원격에 둔다. 규칙 전문은 `CLAUDE.md`. 측정 결과와 결정은 휘발되지 않게 이 문서와 PR 본문에 옮긴다.
- 병합은 PR + merge commit(squash 금지). 작업 전 `progressed`와 맞출 때 `progressed`가 `claude/dev`를 이미 포함하면 fast-forward로 맞추고, 실제로 갈라졌을 때만 병합한다. `--no-ff` 동기화 병합 커밋은 만들지 않는다(2026-11-11 `CLAUDE.md` 정정). rebase와 force push는 쓰지 않는다(사용자 요청으로 예외: 아래 PR #6, #7 정리).
- PR은 세션에 연결된 사용자 GitHub 토큰으로 생성되어 작성자가 사용자로 표시된다. 커밋 작성자는 `Claude`이며 `Co-Authored-By` 트레일러가 있다. PR 본문에 "구현 Claude Code(AI) · 요구사항, 결정, 병합 사용자"를 명시한다.
- 문서는 `docs/00~04`와 `CLAUDE.md`를 저장소에서 관리하고, 05는 이 프로젝트에서만 관리한다. 04, 00~02를 고치면 저장소와 프로젝트를 같은 내용으로 맞춘다.
- 문서 PR #3은 병합 후 `progressed`가 되돌려져(사용자 조치) 반영되지 않았고, PR #4로 최신화해 재제출하여 08:12Z(UTC)에 병합되었다.
- 코드 PR #1, #2, #5는 사용자가 닫았고(미병합), 같은 변경을 PR #6(`claude/dev` → `progressed`)으로 다시 제출해 **9aedb9f로 병합되었다**. 사용자 요청으로 `claude/dev`를 `progressed`(a31bbb0)에서 새로 시작해 feat 커밋 2개만 `Claude-Session:` 트레일러 없이 옮겼다(내용은 이전과 동일, force push는 `--force-with-lease`로 이 브랜치에만 수행). 앞으로 커밋·PR에 세션 링크를 넣지 않는다. PR 생성 시 GitHub 쪽에서 세션 링크 푸터가 자동으로 붙을 수 있어 생성 직후 확인해 제거한다. `progressed`에 병합된 문서 커밋(aca8b00~0aaf7fc, 729b386)에는 트레일러가 남아 있고, 사용자가 해당 세션을 닫아 처리하기로 했다.
- 최종 `main` 결합은 미정이다. 후보: 무관한 이력 병합(`--allow-unrelated-histories`), 기본 브랜치를 `progressed`로 변경, squash. `main` 반영은 승인 항목이다.
- 제출 맥락: 산학협력과제 최종 결과물(GitHub 저장소, 논문 형식 결과보고서, 사업단 요약 보고서) 마감 11/29. 학생별 기여율 평가에서 GitHub 구현물과 논문을 중점 검토한다. AI 보조 커밋의 평가 반영 방식은 교수 확인 전이다.

## 10. Session Handoff (다른 세션에서 이어가기)

**저장소와 프로젝트에 남아 있어 이어갈 수 있는 것**
- 저장소 `IlV3Vll/cite-path-tracer`: `CLAUDE.md`(작업 지침), `docs/00~04`(기준 문서), 브랜치 `claude/dev`(작업. PR #7은 병합됨), `progressed`(기준).
- 이 Claude 프로젝트: 프로젝트 지침, 문서 00~05(05는 이 문서이며 저장소에는 없음).
- PR 본문(요구사항 근거, 설계 결정, 가정, 미검증 범위)은 결정 이력의 일부다.

**세션 안에만 있어서 새 세션에서는 없는 것**
- 대화 맥락. 새 세션은 이전 대화를 기억하지 못한다. 결정과 상태는 이 문서와 PR 본문이 유일한 전달 수단이다.
- 작업 공간 파일: 임시 검증 환경(`/tmp/verify`의 jsdom·fake-indexeddb 스크립트와 합성 fixture 5개, 약 10KB). 저장소에 없다. 필요하면 `npm i jsdom fake-indexeddb`를 저장소 밖 디렉터리에 설치하고 `arxivParser`/`globalPaperCache`에 대한 검증 스크립트를 다시 작성한다. vitest + jsdom 도입이 승인되면 저장소 테스트로 대체한다.
- 타입 검사용 TypeScript 컴파일러(저장소 devDependency에 없음): 저장소 밖에서 `npm i typescript@5`로 설치해 `tsc --noEmit -p tsconfig.json`을 실행한다.
- 로컬 전용 백업 브랜치(푸시하지 않았음).
- `claude/wip` 실험 재현 재료(저장소에 없음): chunk JSON(저장 HTML에서 `experiments/extract-chunks.mjs`로 재생성, jsdom은 저장소 밖 설치 후 `JSDOM_API` 지정), 모델 파일(npm `dsh-plugin-discover-model@0.1.0`을 저장소 밖에서 받아 `<MODEL_PATH>/Xenova/multilingual-e5-small/`에 배치), wasm 프로브(임시 MV3 확장 + Playwright, 보존 안 함). `onnxruntime-node`는 `npm i --ignore-scripts`가 필요했다(설치 스크립트가 막힌 호스트에서 GPU 바이너리를 받으려 함).

**재개 절차**
1. 새 세션을 이 프로젝트에 연결하고, 저장소를 세션에 추가한다(사용자의 GitHub 연결 필요).
2. `CLAUDE.md`와 이 문서를 읽는다. 문서와 코드가 충돌하면 코드가 기준이다.
3. `git fetch` 후 `claude/dev`와 `claude/wip`를 확인한다(원격 fetch refspec이 `progressed`만 포함하므로 `git fetch origin claude/dev claude/wip`를 따로 실행). `claude/wip`에 이어서 할 시도가 있는지 이 문서의 최신 이력으로 확인한다. PR #7은 병합되었으므로(18037a9) 새 작업 전에 `claude/dev`를 `progressed`로 fast-forward한다(rebase, `--no-ff` 동기화 병합 금지). 두 브랜치가 실제로 갈라졌을 때만 병합한다.
4. 커밋·PR에는 `Co-Authored-By`만 남기고 세션 링크는 넣지 않는다. PR 생성 직후 본문에 세션 링크가 붙었는지 확인한다.
5. §7의 승인 대기 항목은 사용자 승인 없이 진행하지 않는다.

**유의**: 세션을 삭제하거나 비공개로 두어도 저장소·프로젝트 상태에는 영향이 없다. 이미 병합된 커밋의 `Claude-Session:` 트레일러는 링크만 죽는다.

## 11. Update History

### 2026-11-11 (초기 작성 ~ D-6 확정, 요약)
- 문서 작성과 코드 정적 분석으로 체크리스트를 근거 파일과 함께 분류(KI-1~KI-10)하고, 사용자 결정 D-1~D-8을 반영(백엔드 `Discarded`, 신규 서버·Trail 후보 안내를 Planned에 추가, KI-11). D-6은 페이지 단위 Trail, 임시/확정 연결, 이력 패널, IndexedDB 영속화로 정의하고 해석 5건을 확정. 코드 변경 없음

### 2026-11-11 (D-6 병합 규칙 확정)
- 병합은 자체 Trail에 질문이 없는 경우만 허용, 병합 후 질문은 대상 Trail 대화로 이어짐, 확정된 논문 재진입 시 이전 Trail을 불러올지 질문, 임시 연결은 탭 닫기 시 삭제
- 세부 동작 확인 항목 3건으로 교체
- 코드 변경 없음

### 2026-11-11 (결함 정리 + 데이터 모델 구현)
- 저장소(`progressed` @ 4a816d7)에 접근해 작업 브랜치에서 구현
- KI-2, KI-3, KI-6 수정, KI-4는 하드코딩만 제거(CORS 미확인으로 Open). 신규 KI-12, KI-13 기록
- 정규 paperId, chunk.referenceIds, citation 영속화, 식별자 인덱스, parserVersion 구현. IndexedDB v3
- 검증: `npm test` 11건, tsc, build 통과. 파서·IndexedDB는 합성 fixture + 임시 환경에서만 확인. 실제 논문·확장 실행 미확인
- 주요 가정: 신형 arXiv ID만 지원 / 버전은 paperId에 포함하지 않고 마지막 파싱이 덮어씀 / 레거시 레코드는 삭제·재키잉하지 않고 읽을 때 정규화 / 표·목록·캡션 안 인용은 `chunkId=null` / 서버 주소는 빌드 환경변수로 분리(manifest 권한·API 계약 변경 없음)

### 2026-11-11 (저장소 문서 반영, 브랜치·PR 운영 정리)
- 코드 PR #1은 반려되어 `claude/dev`에 보관. 문서를 먼저 반영하는 순서로 변경
- 저장소에 `docs/00~04`와 `CLAUDE.md` 추가(PR #4). 05는 저장소에 두지 않기로 함. `docs/further.txt` 삭제는 사용자 요청
- 04 §10에 D-1~D-8 기록, D-1에 따라 00·01·02의 fallback 서술 정리, Kùzu/DuckDB 후보를 REJECTED로 변경. 기존 04 §10(Claude 지침)은 제거하고 규칙은 `CLAUDE.md`로 통합
- 브랜치 운영 규칙과 제출 맥락을 §9에 기록. 이 문서의 "PR #1" 표기를 `claude/dev`로 교체
- 코드 변경 없음

### 2026-11-11 (문서 PR #4 병합, 코드 PR #6 제출)
- 문서 PR #4 병합(a31bbb0). `progressed`를 `claude/dev`에 merge(4f3b267, 충돌 없음)하고 push
- 병합 후 트리에서 `npm run build` 성공, `npm test` 11건 통과를 재확인. 새 코드 변경 없음
- 사용자 요청으로 `claude/dev`를 `progressed`에서 다시 시작해 feat 커밋 2개를 세션 링크 없이 재생성(af6d4a8, 074fca9)하고 PR #6을 제출. 병합 커밋(4f3b267)은 제거됨. 트리는 이전과 동일하며 `npm run build`, `npm test` 11건 통과를 재확인(§9)
- 이 문서의 "04 §11" 참조를 "04 §10"으로 정정하고, 완료된 항목(04 §10과 `CLAUDE.md` 중복 정리)을 확인 필요 항목에서 제거

### 2026-11-11 (PR #6 병합, Retriever 구현, 세션 인수인계)
- 코드 PR #6 병합(9aedb9f). 사용자가 확장이 여전히 정상 동작한다고 보고(확인 범위 미상, 상태 등급은 유지)
- `claude/dev`에 `progressed`를 merge하고 Retriever 인터페이스와 전략(BM25, Dense 어댑터, RRF, Reranking 어댑터, Passthrough), 평가 지표를 구현해 PR #7 제출. 신규 의존성 없음, `chatStore`·UI 미연결, `npm test` 36건 통과
- 가정: "제시된 모델들"은 docs/03 §6의 4개 전략 + passthrough로 해석. 임베딩·재정렬 모델 자체는 구현하지 않음(승인 대기)
- docs/04 §4를 구현에 맞춰 갱신
- §10에 세션 인수인계 절차 추가

### 2026-11-11 (PR #7 정리, 동기화 규칙 정정)
- 사용자 지적: `progressed`가 이미 `claude/dev`를 포함해 fast-forward가 가능한데 `--no-ff` 동기화 병합 커밋(c174b00)을 만들었다. Claude의 실수
- `claude/dev`를 `progressed`(9aedb9f)에서 다시 만들어 Retriever feat, docs 04 §4를 옮기고(트리 동일) `CLAUDE.md` 정정 커밋을 추가. 30144cb를 `--force-with-lease`로 push(사용자 승인), PR #7은 그대로 열림(커밋 3개)
- `npm run build` 성공, `npm test` 36건 통과 재확인
- §9와 §10의 동기화 절차를 fast-forward 우선으로 변경

### 2026-11-11 (모델 후보 조사, 질문 언어·의존성 결정)
- 임베딩·재정렬 후보를 조사해 제시(구현 없음, 04에는 기록하지 않음, PROPOSED). 사용자 결정: 질문 언어에 한국어 포함(D-9), Transformers.js 의존성과 필요 시 offscreen 권한 승인(D-10), 재정렬 API 전송은 미승인
- 확인: 현재 BM25는 한국어 질문에서 0건. 작업 환경에서 모델 허브에 접근할 수 없어 모델 메모리·지연은 측정하지 못했다

### 2026-11-11 (claude/wip 도입)
- 사용자 제안: 확정 전 시도는 `claude/dev`(병합 판단선)와 분리해 force로 관리하되 세션이 끊겨도 이어갈 수 있게 원격에 보관한다
- `claude/wip` 신설(1577b42), `CLAUDE.md`에 브랜치 표와 규칙 추가(`claude/dev`의 네 번째 커밋, PR #7에 포함). 이 브랜치 한정 force push 사전 승인. 코드 변경 없음
- 실험으로 의존성·권한·전송 범위를 바꾸는 경우에도 승인 범위(D-10: Transformers.js, 필요 시 offscreen)를 벗어나지 않는다

### 2026-11-11 (claude/wip 첫 실험: 한영 BM25, 합성 데이터)
- 사용자 의견: BM25는 cross-encoder와 결합하기보다 단독 사용이 낫다. `claude/wip` 93e3456: 토크나이저를 한글/한자/가나/그 외 문자 체계 경계에서 분리(조사 붙은 영어 용어 해결), 테스트 37건, 빌드 통과, `experiments/synthetic-ko-bm25.ts` 추가
- 합성 데이터(영어 chunk 20개, 질문 12개 x 3종) 결과는 구조적 한계 확인용이다: 영어 1.00 / 영어 용어+한국어 조사 1.00(기존 토크나이저 0.83) / 한국어만 0.00(빈 결과 12/12). 실제 논문 결과는 다음 항목과 §3 "실험 결과 A"

### 2026-11-11 (claude/wip 두 번째 실험: 실제 논문 Dense 1단계, 로컬 실행 확인)
- 사용자 정정: "세션 결정"은 "청크 결정"(어떤 chunk를 근거로 고를지)을 뜻했다. 실제 논문 파일(arXiv HTML 저장본, 1706.03762)을 받아 Dense 1단계와 로컬 실행을 검증했다
- `claude/wip` e8ecc22: `@huggingface/transformers` 추가(D-10), `TransformersEmbedder`, `experiments/` 스크립트 3종. `npm test` 37건, `npm run build` 통과. 임베더 단위 테스트 없음
- 결과와 한계는 §3 "실험 결과 A". 요지: 소규모·AI 라벨 세트에서 Dense가 BM25 이상, 한국어만 쓴 질문은 BM25 후보 0개·Dense R@5 0.86
- **MV3 기본 CSP는 wasm을 차단하며 `'wasm-unsafe-eval'` 명시가 필요**(이전 발언 정정). 새 승인 항목(CSP, COOP/COEP, 모델 배포 방식)은 §7, 수식 이중 추출은 KI-14

### 2026-11-11 (승인 반영, 평가 데이터셋 충분성 판단)
- 사용자 승인: manifest CSP `'wasm-unsafe-eval'`과 COOP/COEP(D-11), 모델 가중치를 확장에 포함(D-12). 코드 반영은 아직 하지 않았다(`claude/wip` e8ecc22에 임베더만 있음). 다음 작업: 토크나이저·TransformersEmbedder·manifest 변경을 정리된 커밋으로 `claude/dev`에 옮겨 PR, 공식 모델 파일 확보
- 평가 데이터셋(21문항, 논문 1편, AI 라벨)은 개발 중 점검용으로는 쓸 수 있으나 연구 결과 주장에는 부족하다는 판단을 사용자에게 전달했다. 데이터셋 설계(질문 수·라벨링·대상 논문)는 승인 대기 항목이다

### 2026-11-11 (저장소 재점검, Retriever 연결 순서 정정)
- 사용자 요청으로 코드 변경 없이 저장소(`progressed` 18037a9)를 읽고 `npm test` 36건, `tsc --noEmit`, `npm run build`를 재실행해 통과를 확인. 작업 트리 변경 없음
- 문서와 코드의 불일치 정정: PR #7 병합 반영, `README.md`는 0바이트 빈 파일, 추적되는 0바이트 `trailChat` 발견(KI-15)
- 코드로 확인: `askQuestion`은 폐기된 `/api/chat`에 prompt 등만 전송하고 chunk는 보내지 않음, `lib/retrieval/*`·`getChunksForTrail`·`findPaperIdByIdentifier`·`getPaper`·`useTrailStore`·`zustand`는 호출처 없음, `server.py`에 CORS 없음, `host_permissions`는 arxiv.org뿐(KI-4 정황, 실행 확인 전). 외부 리소스 로드는 OpenAlex `fetch` 하나뿐(COEP 영향은 미검증)
- 초기 제안(BM25 기준선을 `askQuestion`에 먼저 연결)은 D-9를 반영하지 않아 철회하고, 권장 순서와 승인 조건을 §7·§8에 기록. 모델 가중치의 git 반영 방식과 04의 `IN USE` 정의 충돌을 확인 필요 항목에 추가
- 코드·04·저장소 변경 없음

### 2026-11-16 (모델 파일 검증)
- 사용자가 허브에서 받은 q8, fp32, 토크나이저·설정 파일을 제공. SHA-256이 제공값과 일치했고, q8 관련 파일은 실험에 쓴 npm 재배포본과 바이트 동일
- 저장소 밖 사본(`claude/wip` e8ecc22 export)에서 임베더 동작 확인과 fp32 대 q8 비교(합성 입력 8+8, §3 "실험 결과 B")
- 실제 논문 실험 재현은 재료(저장 HTML, `chunks.json`) 부재와 arXiv 접속 불가로 하지 못함. 모델 라이선스 미확인
- 저장소, 코드, 브랜치 변경 없음

### 2026-11-16 (사용자 결정 반영: wip 정리, 로컬 검색 연결, scripts 삭제, PR #8)
- 사용자 결정: 가중치는 `.gitignore` 방식, D-12 공식 출처에 `intfloat/multilingual-e5-small` 허브 병기, 권장 순서 4→2→3→5 진행, `scripts/`가 다시 읽힐 경로가 있으면 삭제, 로컬 검색까지 구현·커밋 후 진행
- `claude/dev`를 `progressed`(18037a9)에 fast-forward 후 커밋 6개를 만들어 push(force 없음), PR #8 생성. 본문에 자동으로 붙은 세션 링크는 제거했다. 커밋에는 `Co-Authored-By`만 둔다
- 구현: 토크나이저 경계 분리, TransformersEmbedder(+`wasmPaths`·캐시 설정), `@huggingface/transformers` 4.3.2(D-10), manifest CSP·COOP/COEP(D-11), `npm run model:install`(SHA-256 검증), 로컬 검색(`localSearch.ts`, `evidence.ts`), `ChatMessage.evidence`와 UI, 상태 표기 `LOCAL_SEARCH` 의미 변경
- 발견: Transformers.js 기본값은 ORT wasm을 jsdelivr CDN에서 받으며(D-12·MV3 CSP 위배), wasm 실행 파일의 blob URL import는 CSP가 막는다 → 확장 안 경로 지정과 `useWasmCache=false`로 해소. 빌드에 쓰이지 않는 asyncify wasm 27 MB가 포함된다(KI-16)
- 검증: `npm test` 39건, tsc, build 통과. 실제 Chrome(일반 탭 확장 페이지)에서 합성 논문 6 chunk로 동작·서버 payload·모델 누락 시 동작 확인(실험 결과 C). 실제 사이드패널·arXiv 실논문·COEP 영향·"근거 부족" 분기는 미검증
- `scripts/` 삭제: 저장소 안 참조 없음(grep), 키는 환경변수에서만 읽음, 12개 파일 596줄을 별도 커밋으로 삭제. 사용자의 조건부 지시("다시 읽게 되는 경로가 발생하나? 그럼 지워줘")는 "참조 경로는 없으나 저장소 전체 검색 시 읽힐 수 있다"고 해석해 삭제했다. 이력에서 복원 가능
- 서버 API 계약·전송 범위·manifest 권한(D-11 범위 밖)은 변경하지 않았다. 현재 서버 답변은 근거 기반이 아니다(KI-17)

### 2026-11-16 (모델 라이선스 보고 반영, PR #9)
- 사용자 보고: `intfloat/multilingual-e5-small`은 MIT, `Xenova/multilingual-e5-small`은 별도 표기 없음. 직접 확인하지 못했다(허브 접근 불가). 04 D-12와 미해결 목록에 반영(PR #8에 커밋 추가). 남은 결정: MIT 고지문을 패키지에 포함할지, 변환본 표기 부재를 어떻게 다룰지

### 2026-11-16 (서버 계약 v1 승인, 새 서버 구현과 프론트엔드 연결)
- 사용자 요청 "backend 로직도 연결해줘"는 범위가 갈려(기존 `backend/` 연결은 D-2와 충돌, 근거 전송은 계약 승인 필요) 확인 질문을 했고, 답변: 근거 chunk 전송 계약 신설 + 최소 필드. 사용자의 추가 질문("인용 문맥을 안 보내면 활용하기 어렵지 않나, 서버가 정적 검색을 하나")에 서버는 조회하지 않으며(D-1) 본문에는 `[3]` 표기만 있어 참고문헌 서지정보가 필요하다고 답하고 "최소 필드 + 참고문헌 메타데이터"를 제안, 사용자가 승인(D-13), 근거 미저장 수락(D-14), 새 서버(D-15)
- 모델 라이선스(사용자 보고): 원 모델 MIT, `Xenova` 변환본은 별도 표기 없음. 직접 확인하지 못했다
- 구현(PR #9): 새 서버 `server/`(FastAPI, 익명 토큰, 메모리 대화 저장소, 근거 기반 프롬프트, SSE, CORS 환경변수, 스텁 생성기, 테스트 16건), 프론트엔드 `chatPayload.ts`·`sse.ts`·`ragClient.ts` 교체, `conversationId`, 근거 ID `T{순번}E{번호}`, 전송 범위 고지 문구
- **하지 않은 것**: LLM 제공자 어댑터(제공자·비용·외부 서비스 승인 필요), 호스팅, 보존 정책, 기존 `backend/` 삭제·수정, manifest 권한 변경
- 검증: 프론트엔드 `npm test` 46건, tsc, build, 서버 unittest 16건. 실제 Chrome에서 라이브 서버와 end-to-end(실험 결과 D, 합성 논문, 스텁). 실제 LLM 답변 품질·실제 사이드패널·실논문은 미검증
- **정정(2026-11-16 16:43 사용자 지적)**: PR #8은 이미 병합된 상태(head 45bc2ce, merge e442905)였는데 열려 있는 것으로 보고 본문과 이 문서를 갱신했다. PR #8 본문은 원래대로 복원했고 병합 뒤 커밋은 새 PR #9로 제출했다

### 2026-11-16 (PR #9: LLM 어댑터, 이력 예산, 호스팅 분리, 고지문, 삭제 묶음, 고아 캐시 정리)
- 사용자 지시: 이전 모델 `openai/gpt-oss-120b` 유지, 호스팅은 원래 방식을 분리해 교체 가능하게, 이력 압축은 간단한 로직으로, MIT 고지문 포함, 삭제 묶음 승인("삭제해"), PR은 사용자가 검토("그럴게")
- 구현: `GENERATOR=openai` 어댑터(OpenAI SDK, Groq 호환 엔드포인트 기본값, `LLM_MODEL`·`LLM_BASE_URL`·`LLM_API_KEY`, temperature 0, max_tokens 4096, `content` 델타만 전달). 로컬 가짜 OpenAI 호환 서버로 테스트, 실제 제공자 미호출
- 이력: 턴 수 대신 글자 예산(D-17). 요약 압축과 유휴 TTL은 제안만 하고 구현하지 않았다(요약은 LLM 호출이 늘고 요약문이 근거 없는 서술이 될 수 있음)
- 호스팅: `server/hosting/`에 cloudflared 터널 스크립트와 설명(PROPOSED). 서버 코드는 호스팅을 모른다
- 고지문: `frontend/public/THIRD_PARTY_NOTICES.txt`(모델 MIT, onnxruntime-web MIT, Transformers.js Apache-2.0). 허브 페이지에 저작권자 표기가 없어 모델 MIT 전문의 저작권 줄은 `[저작권자 미확인]`
- 삭제(별도 커밋): `backend/`(adbf679), `useTrailStore.ts`와 빈 `trailChat`(587e801), `zustand`(07b61c9). 고아 캐시 정리 루틴(2e78547, D-18)
- 프론트엔드 고지문에 외부 LLM 제공자 전달 가능성을 추가
- 검증: 서버 unittest 25건, 프론트엔드 `npm test` 48건, `npm run build` 통과. 실제 Chrome 하니스에서 고아 캐시 정리 범위 확인(고아 2건과 `trail_` 2건만 삭제, 정상 키 보존, 재실행 무동작). 실제 LLM, 사이드패널, 실논문은 미검증
- 발견: 사용자가 추가한 `onnxruntime-web` 1.31.1은 Transformers.js가 쓰는 중첩 1.31.0-dev 빌드와 버전이 다르다. `localSearch.ts`는 최상위 패키지의 wasm을 import한다. Chrome에서는 동작했으나 어긋남이 남아 있다(Needs Verification)
- 가정: LLM 제공자를 Groq로 이어받은 것은 이전 구성에서 읽은 것이다. 비용·한도는 확인하지 않았다
- 새 외부 의존성: `server/requirements.txt`의 `openai`(기존 backend가 쓰던 SDK). 승인 여부 확인 필요
