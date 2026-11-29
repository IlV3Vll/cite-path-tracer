# e3-relation

RQ3(E3)의 평가 도구와 기록이 있는 폴더입니다. 기준선·C1·C2 측정 하네스와 답변 단계 입력 생성이 여기에 있고, 여러 실험이 함께 쓰는 답변 생성·채점 도구(`answer_*`), 파서, 코퍼스·문항 세트는 `../common/`에 있습니다(`../common/README.md`). **논문 절·RQ·E 번호·결과 파일의 대응과 입출력 위치는 `../README.md`에 있습니다.** RQ3 결과 요약은 `RQ3_RESULT.md`다.

제품 코드에는 조건 C(관계 인식 검색)가 구현되어 있지 않습니다(`c1.mjs`는 오프라인 측정용 재구현). 평가 설계는 `docs/03_RESEARCH_AND_EVALUATION.md`에 반영되어 있습니다. 결과는 제품 성능 주장에 쓰지 않습니다.

> 이 README의 아래 내용 중 "기준선 결과"는 Node 하네스 측정 기록이며 현재 측정 기준은 제품 경로입니다(`DESIGN_DRAFT3.md` §10.4, `RQ3_RESULT.md`).

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `scripts/` | `.py`·`.mjs` 측정 스크립트 |
| `data/` | 검토 전 문항 기록(`questions_draft2.json`). 현행 문항·코퍼스·필수 요점은 `../common/data/` |
| `docs/` | 설계·결과 문서(`DESIGN_DRAFT*.md`, `ANSWER_STAGE_DRAFT.md`, `RQ3_RESULT.md`) |
| `results/` | 점수 CSV와 `MANIFEST.md` |
| `.work/` | 로컬 전용(gitignore). 이 폴더의 실행 결과와 답변 입력·원본 응답. 파싱 결과는 `../common/.work/parsed` |

## 구성

아래 표의 파일명은 위 폴더 안의 이름입니다(스크립트는 `scripts/`, 문서는 `docs/`). `../common/`에 있는 것은 경로를 적었습니다.

| 파일 | 용도 | 상태 |
|---|---|---|
| `../common/data/corpus.json` | 코어 5편 + 방해 3편의 arXiv ID·제목 접두·역할 | 사용자가 제공한 HTML 8편 기준 |
| `../common/scripts/vite.extractor.config.js` | 제품 파서(`arxivDocumentExtractor.iife.ts`)를 단일 스크립트로 묶음 | 동작 확인 |
| `../common/scripts/parse_html.mjs` | 저장된 arXiv HTML을 제품 파서로 파싱해 `../common/.work/parsed/`에 저장 | 동작 확인(puppeteer-core 로컬 설치 필요, 저장소 의존성 아님) |
| `baseline.mjs` | A, B, B+cur의 검색 결과·방해 chunk 유입 측정 | 아래 결과 |
| `o1.mjs` | 보조 탐색 O1(제목+초록 임베딩으로 논문 단위 라우팅) δ 스윕. `baseline.mjs`의 B와 δ=∞ 일치를 자체 검증 | 결과는 `DESIGN_DRAFT3.md` §6. 탐색 실험이며 δ를 고르지 않음 |
| `batch_check.mjs` | 임베딩 batch 크기(1·8·16)가 벡터·상위 5개·hit에 주는 영향 측정. 공유 캐시와 분리 | `DESIGN_DRAFT3.md` §10.1 |
| `make_b8_cache.mjs` | `batch_check.mjs`의 batch 8(제품과 같은 논문 단위) 벡터를 하네스 캐시(`.work/emb_cache_b8.json`)로 변환 | §10.1 |
| `bench_browser.mjs` + `../common/scripts/bench_browser/` | 브라우저(WASM)에서 제품 `TransformersEmbedder`로 batch 크기별 속도·벡터 측정(헤드리스 Chrome, puppeteer-core는 저장소 밖 로컬 설치). `vite build -c ../experiments/common/scripts/bench_browser/vite.bench.config.js` 후 `PUPPETEER_DIR=/tmp/pptr node scripts/bench_browser.mjs` | `DESIGN_DRAFT3.md` §10.2 |
| `product_browser.mjs` | 제품 `searchTrail`을 헤드리스 Chrome(WASM, 제품 Worker·batch 1)에서 그대로 호출해 A·B를 측정하고 Node 하네스(batch_<크기>.json 벡터)와 상위 5개·hit을 대조. `../common/scripts/bench_browser/product_main.ts`가 페이지 쪽 코드 | `DESIGN_DRAFT3.md` §10.3, 결과 `.work/product_results.json` |
| `answer_inputs.mjs` | 제품 경로 상위 5개(A·B)를 제품 `buildChatPayload`로 `/v1/chat` 요청 본문으로 만듭니다(LLM 호출 없음). 근거 안 Gold 포함 여부도 계산 | `ANSWER_STAGE_DRAFT.md`, 출력 `.work/answer_inputs.json` |
| `answer_inputs_check.py` | 위 입력을 서버 `ChatRequest` 스키마로 검증하고 프롬프트 글자 수를 셉니다 | `python3 scripts/answer_inputs_check.py` |
| `../common/scripts/answer_run.py` | 고유 입력(내용 해시 기준 107개)을 서버 어댑터로 3회씩 생성합니다. 재개·재시도, `finish_reason`·토큰 기록. 사용자 실행(실제 제공자 필요) | `python3 ../common/scripts/answer_run.py --reps 3 [--dry-run]`, 출력 `.work/answer_runs.jsonl` |
| `../common/scripts/answer_smoke.py` | 소량(층별 1건, `--long`은 가장 긴 프롬프트)으로 `finish_reason`·인용 형식을 확인합니다. 사용자 실행 | `python3 ../common/scripts/answer_smoke.py --n 5 --long`, 출력 `.work/smoke_out.json` |
| `../common/scripts/test_answer_run.py` | 위 두 스크립트의 가짜 제공자 단위 테스트 9건 | `cd ../common/scripts && python3 -m unittest test_answer_run -v` |
| `../common/data/required_points_draft.json` | 문항별 필수 요점 초안(48문항·92개, DRAFT_UNREVIEWED). 사용자 검토 후 고정 | `ANSWER_STAGE_DRAFT.md` §3 |
| `c1_diag.py` | C1 진단: Gold가 논문 안에서 몇 위인지, 오라클 논문 라우팅의 상한(LLM 호출 없음) | `DESIGN_DRAFT3.md` §10 |
| `export_results.py` | 답변 단계 점수만 본문 없이 `results/` CSV로 내보냅니다 | `results/MANIFEST.md` |
| `score_stats.mjs` | 정답 라벨 없이 점수 분포(1위−5위 폭)만 계산. C2의 λ 고정 근거 | `DESIGN_DRAFT3.md` §9 |
| `c1.mjs` | 조건 C1(키 해석 + 인용 문맥·인용 논문 슬롯)과 C2(이웃 prior λ)를 A·B·B+cur와 함께 측정. 질문은 1개씩 캐시 없이 임베딩하고 A/B/B+cur를 baseline과 자체 대조합니다. 파라미터는 `DESIGN_DRAFT3.md` §9에서 사전 고정 | 결과는 §10. 탐색 실험이며 제품 성능 주장이 아님 |
| `../common/data/questions_draft3.json` | 질문 48개(S1–S5), Gold chunk 후보(S4는 `gold_groups`), 대체 Gold 칸, 영어 문항 칸, 인용 연결 태그, 검토 기록. 사람이 검토한 문항 | 48문항 모두 검토를 마쳤습니다(수정한 6문항은 재검토했습니다). chunk 본문 대조 여부는 미확인 |
| `data/questions_draft2.json` | 검토 전 버전(기록용) | 대체됨 |
| `DESIGN_DRAFT3.md` | 설계·결정 기록·가설 매트릭스·Gold 검토 기준(draft-2에 결정 반영) | 03 미반영 |
| `DESIGN_DRAFT2.md` | 이전 버전(기록용) | 대체됨 |

논문 본문과 파싱 결과(`.work/`)는 저장소에 두지 않습니다(arXiv 논문별 라이선스가 다릅니다). `.work/`는 gitignore됩니다.

## 실행

```bash
# 1) 파서 번들 (extension 의존성 사용)
cd extension && npx vite build -c ../experiments/common/scripts/vite.extractor.config.js
# 2) 사용자가 저장한 HTML 폴더를 파싱 (코어 5편, 방해 3편 폴더를 각각)
#    puppeteer-core는 저장소 의존성이 아니므로 저장소 밖에 따로 설치한다(예: mkdir /tmp/pptr && cd /tmp/pptr && npm i puppeteer-core).
#    제품 파서가 브라우저 DOM에 의존하므로 실제 Chrome에서 같은 코드를 실행하기 위해 쓴다.
cd ../experiments/e3-relation
PUPPETEER_DIR=/tmp/pptr node ../common/scripts/parse_html.mjs <html 폴더>
# 3) 기준선 (모델: extension/public/models/, CPU에서 약 3분)
node scripts/baseline.mjs   # 기본값 ../common/data/questions_draft3.json
# 4) 보조 탐색 O1 (baseline.mjs 뒤에 실행하면 자체 검증이 baseline 결과와 대조한다. 임베딩 캐시를 공유해 수 초)
node scripts/o1.mjs
# 5) C1·C2 (질문 벡터를 캐시에 넣지 않으므로 baseline 캐시와 안전하게 공유)
node scripts/c1.mjs
# 6) 제품 batch(8) 조건으로 재측정: batch_check로 batch_8.json을 만든 뒤
node scripts/batch_check.mjs --sizes 1,8,16 && node scripts/make_b8_cache.mjs
E3_EMB_CACHE=.work/emb_cache_b8.json node scripts/baseline.mjs --out .work/baseline_results_b8.json
E3_EMB_CACHE=.work/emb_cache_b8.json E3_BASELINE=.work/baseline_results_b8.json node scripts/c1.mjs --out .work/c1_results_b8.json
```
## 제품 경로 측정 (브라우저)

```bash
cd extension && npx vite build -c ../experiments/common/scripts/bench_browser/vite.bench.config.js
cd ../experiments/e3-relation && PUPPETEER_DIR=/tmp/pptr node scripts/product_browser.mjs --node-batch 1   # 약 4분(코어 2개)
```

`E3_EMB_CACHE`를 주면 passage는 그 캐시에 있는 벡터만 쓰고 없으면 오류로 멈춥니다(배치 구성이 순위를 바꾸므로 제품과 같은 batch로 만든 벡터만 쓰기 위함).

## 입력·출력

- 입력(로컬 전용): `../common/.work/parsed/`(파싱 결과), `../common/data/`(코퍼스·문항·필수 요점). 저장소만으로는 실행되지 않습니다.
- 출력(`.work/`, gitignore): 기준선·C1·O1 결과(`*_results*.json`), 임베딩 캐시, 답변 입력(`answer_inputs.json`)·원본 응답(`answer_runs.jsonl`)·채점 묶음(`judge/`).
- 저장소에 있는 결과: `results/`(점수 CSV 2개, `export_results.py`로 생성, `MANIFEST.md`에 생성 스크립트·입력 sha). 요약은 `docs/RQ3_RESULT.md`, 원문은 `docs/DESIGN_DRAFT3.md` §10과 `docs/ANSWER_STAGE_DRAFT.md` §12.
- 답변 생성·채점은 `../common/scripts/answer_run.py`, `answer_judge.py`, `answer_score.py`(`ANSWER_WORK` 기본값이 이 폴더의 `.work/`).

## 기준선 결과

조건 C를 만들기 전에 A, B, B+cur만 측정했습니다. **C의 결과는 보지 않았습니다.** 사용자 검토 반영(Gold·문항 변경) 뒤 다시 측정했고, 아래 표는 draft-3 기준입니다.

- 설정: 제품의 질문 원문 경로를 재구현(제품 코드 경로를 그대로 부르지 않음). `multilingual-e5-small` q8, `query:`/`passage:` 접두, 50자 미만 chunk 제외, 코사인 상위 k=5, 플래너 off, 질문은 한국어만.
- A: 현재 논문만. B: Trail 전체 flat 검색. **B+cur**: 현재 논문 유사도 상위 2개를 먼저 확보하고 나머지 3개를 B 순위에서 채움(관계 정보 없이 현재 논문 슬롯만 예약하는 통제 arm, 2는 튜닝한 값이 아님).
- Trail: D0 = 현재 논문 + 코어 안에서 현재 논문이 인용한 논문(ZSR→Demo·SC·CoT·STaR, STaR→CoT·Demo·SC, SC→ZSR·CoT). D3 = D0 + 방해 3편. 이는 실험이 구성한 Trail이며 조건 C의 연결 규칙(식별자 우선, 없으면 제목 대체)과 무관합니다.
- hit: S1–S3은 Gold 중 하나라도, S4는 `gold_groups`의 각 그룹(논문 쪽)에서 하나씩. Gold는 사용자 검토·승인을 거쳤으나 chunk 본문 대조 여부는 확인하지 못했습니다. 숫자는 문항 수이며 Gold가 바뀌면 달라집니다.

hit한 문항 수 (D0 / D3 동일):

| 층 (n) | A | B | B+cur |
|---|---|---|---|
| S1 (12) | 5 | 3 | 5 |
| S2a (6) | 0 | 3 | 3 |
| S2b (6) | 0 | 3 | 2 |
| S3 (12) | 7 | 6 | 6 |
| S4 (6) | 0 | 2 | 1 |

D3에서 상위 5개 중 방해 논문 chunk 평균 수:

| 층 | A | B | B+cur |
|---|---|---|---|
| S1 | 0 | 1.58 | 1.50 |
| S2a | 0 | 1.00 | 0.67 |
| S2b | 0 | 0.67 | 0.67 |
| S3 | 0 | 0.92 | 0.83 |
| S4 | 0 | 0.17 | 0.17 |
| S5 (6) | 0 | 1.33 | 1.17 |

인용 연결 방식 하위 집합(S2a+S4, D0): 식별자로 연결되는 8문항에서 A 0 / B 2 / B+cur 2, 제목 대체로만 연결되는 4문항에서 A 0 / B 3 / B+cur 2. 이는 B·B+cur의 기준선이며 C의 효과가 아닙니다.

### 이전 측정(draft-2 문항, 사용자 검토 전)

| 층 (n) | A | B | B+cur |
|---|---|---|---|
| S1 (12) | 5 | 2 | 5 |
| S2a (6) | 0 | 2 | 2 |
| S2b (6) | 0 | 4 | 3 |
| S3 (12) | 7 | 6 | 6 |
| S4 (6) | 0 | 1 | 0 |

문항 교체(Z-S1-4, Z-S2a-1, C-S2b-2, T-S4-1, C-S4-1, Z-S4-3→C-S4-2) 외에는 같은 설정입니다. 차이는 모두 교체된 문항에서 나왔습니다.

### 관찰

- S1에서 B는 3/12로 천장이 아닙니다. 그러나 **현재 논문만 보는 A(5/12)와 현재 논문 슬롯만 예약한 B+cur(5/12)가 같은 수치**다. S1의 이득은 관계 정보 없이도 얻을 수 있으므로, 조건 C의 기여는 C가 5/12를 넘는지로 판단합니다.
- D3에서 모든 층의 hit 문항 수가 D0과 같습니다. 방해 chunk는 상위 5개에 들어오지만(S1 평균 1.58개) Gold를 밀어내지는 못했습니다. **오염은 hit이 아니라 방해 chunk 유입 수로 보아야 합니다.**
- 현재 논문 슬롯 2개 예약은 S2b(3→2)와 S4(2→1)에서 인용 논문 hit를 줄였습니다.
- 인용 논문을 ID로 연결할 수 있는 S2a+S4 8문항에서 B는 2/8이라 여지가 크고, 연결할 수 없는 4문항에서는 B가 3/4로 이미 높습니다.
- 오라클 라우팅(정답 논문 집합으로 검색 범위를 한정, draft-2 문항 기준, 커밋하지 않은 임시 스크립트): S1 5, S2a 3, S2b 4, S3 7, S4 1, 방해 chunk 유입은 D3에서 전부 0. 완벽한 논문 수준 라우팅이어도 hit 이득은 작고(S2a·S3 +1문항) S1과 S4는 논문 내부 순위가 병목입니다. 오염 제거와 출처 구분이 주된 이득입니다.
- S3에서 A가 7/12에 그친 것은 상당 부분 Gold가 좁기 때문으로 보입니다. 예: T-S3-1은 정답 설명이 있는 다른 chunk(`S1_p10`)를 가져왔고, C-S3-2는 표 chunk가 상위를 채웠습니다. 대체 Gold를 허용하지 않으면 hit가 과소 집계됩니다.

### 한계

- 문항 48개, 층별 n=6–12, 같은 인용 관계에서 나온 문항은 독립이 아닙니다. 문서 8편, 한 분야(CoT 계열). 기술 통계로만 읽습니다.
- 문항 작성자와 채점 기준 작성자가 같습니다. 사용자 검토는 문항·Gold 목록 기준입니다.
- 재측정 시 hit 문항 수는 재현됐으나, 방해 chunk 유입 평균은 일부 층에서 1 chunk 달랐습니다(draft-2 첫 측정과 저장소 스크립트 측정). 임베딩 배치 구성에 따른 수치 잡음으로 보이며 원인은 확인하지 않았습니다.
- 기준선 miss를 본 뒤 대체 Gold의 필요성을 인지했습니다. Gold 검토자에게는 arm 출력을 공개하지 않습니다(대화에서 T-S3-1·C-S3-2의 miss 양상 두 건은 언급됨).
- 저장된 HTML은 링크를 `#bibN`으로 바꿔야 파서가 인용을 읽습니다(파서가 출처가 다른 링크를 건너뜀). 실제 arxiv.org 페이지에서는 해당되지 않습니다.
