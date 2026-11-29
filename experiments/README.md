# experiments 안내

평가 스크립트, 사전 고정 프로토콜, 결과 기록이 있는 폴더입니다. 모두 소규모 탐색 평가이며 제품 성능 주장에 쓰지 않습니다(문항·Gold·채점 기준 작성자가 같고 모델·채점자가 한 종류입니다). 이 문서는 **어디에 무엇이 있는지, 무엇이 어디에 저장되는지, 무엇이 저장소에 없는지**를 한곳에 모은 색인입니다. 수치와 해석은 각 결과 문서에 있고 여기에는 옮기지 않습니다.

## 0. 폴더 규약

모든 실험 폴더는 같은 구조입니다. 명령은 실험 폴더(`experiments/<실험>/`)에서 실행하며(`python3 scripts/…`, `node scripts/…`), 단위 테스트만 `scripts/`에서 `python3 -m unittest`로 돌립니다.

| 위치 | 내용 | 저장소 |
|---|---|---|
| `README.md` | 그 실험의 입구 | 있음 |
| `docs/` | 프로토콜(`*_PROTOCOL.md`), 결과(`*_RESULT.md`), 설계·진단 문서 | 있음 |
| `scripts/` | 실행 스크립트(`.py`, `.mjs`), 브라우저 하네스, vite 설정, 단위 테스트 | 있음 |
| `data/` | 문항·Gold·요점·코퍼스·계획기 입력 등 사람이 만든 입력과 사전 고정한 규칙의 출력(본문 없음) | 있음 |
| `results/` | 측정·생성 결과 중 저장소에 올리는 것(점수 CSV, 요약, LLM 계획 출력). 본문 없음 | 있음 |
| `.work/` | 논문 본문, 원본 LLM 응답, 임베딩 캐시 등 재생성 가능한 중간 산출물 | 없음(gitignore) |

각 실험·공용 폴더의 README는 같은 순서로 씁니다: 한 줄 목적과 성격(탐색 평가, 제품 성능 주장 아님) → 폴더 구성 → 구성(파일 표) → 실행(어느 폴더에서 어떤 명령) → 입력·출력(저장소 밖 입력, 로컬 산출물, 저장소에 올리는 결과). 수치와 해석은 `docs/`의 결과 문서에 둡니다. `docs/`, `scripts/`, `data/`, `results/` 안에는 README를 두지 않습니다(`results/`는 `MANIFEST.md`). 저장소 전체의 README 기준은 루트 `README.md` "구성".

`common/`은 여러 실험이 함께 쓰는 도구·데이터(답변 생성·채점 모듈, 파서와 브라우저 하네스, 코퍼스·문항 세트, 파싱 결과)를 두며 구조는 같습니다(`common/README.md`). `rq2-citation-context/`, `ki35-attribution/`, `ki14-math-repr/`, `e3-relation/`의 스크립트는 `../common/`을 사용합니다. `query-routing/`은 내려받은 Qasper 데이터와 결과를 실험 폴더 바로 아래에 씁니다(§2.2). 이 README와 각 실험 README·문서에서 파일명만 적은 곳은 위 하위 폴더 안의 이름입니다.

## 1. 논문 절, 연구 질문, 폴더 대응

이름이 세 가지(논문 절, RQ, E 번호)로 갈려 있습니다. RQ3(E3)는 `e3-relation/`, RQ2(E2)는 `rq2-citation-context/`, 오귀속 채점 검증은 `ki35-attribution/`, 수식 이중 추출은 `ki14-math-repr/`에 있고, `common/`은 실험이 아니라 공용 도구·데이터 폴더입니다(폴더 대응 표에 없습니다). 대응은 아래와 같습니다(논문 초안 기준).

| 논문 절 | 연구 질문 | 실험 번호 | 폴더 | 프로토콜(측정 전 고정) | 결과 |
|---|---|---|---|---|---|
| 4.2 청킹 전략 비교 | RQ1 | E1 | `e1-chunking/` | `E1_PROTOCOL.md` | `E1_RESULT.md` |
| 4.3 검색 범위 확장(검색 단계) | RQ3 | E3 | `e3-relation/` | `DESIGN_DRAFT3.md` §1~§9 | `RQ3_RESULT.md`(요약), 원문은 `DESIGN_DRAFT3.md` §10 |
| 4.3 검색 범위 확장(답변 단계, S5 포함) | RQ3 | E3 | `e3-relation/` | `ANSWER_STAGE_DRAFT.md` §1~§11 | `RQ3_RESULT.md`(요약), 원문은 `ANSWER_STAGE_DRAFT.md` §12 |
| 4.4 인용 맥락 구분과 오라클 | RQ2 | E2 | `rq2-citation-context/` | `RQ2_PROTOCOL.md` | `RQ2_RESULT.md` |
| 4.4 검색 병목 후속 검증(C', C'') | RQ2 | E2 | `rq2-citation-context/` | `RQ2_C2_PROTOCOL.md` | `RQ2_C_PRIME_RESULT.md`, `RQ2_C2_RESULT.md`, `RQ2_C_FEASIBILITY.md`, `RQ2_C_RETRIEVAL_DIAG.md` |
| 5.1 보조 실험(BM25 대 Dense, 한영 질의, 계획기, 제목 접두 등) | 설계 선택 | 보조 | `query-routing/` | `query-routing/README.md` | `docs/05_IMPLEMENTATION_STATUS.md` §6 |
| 5.2 파서 한계(수식 이중 추출) | 타당성 위협 | KI-14 | `ki14-math-repr/` | — | `KI14_PARSER_FIX.md`, `MATH_REPR_PROTOCOL.md`·`MATH_REPR_RESULT.md` |
| (오귀속 채점 검증) | RQ2·RQ3 공통 | KI-35 | `ki35-attribution/` | `KI35_PROTOCOL.md` | `KI35_RESULT.md` |

실제 실행 순서는 E3 → RQ2(E2) → E1이었고, E1 이전에 청커를 고정했습니다(논문 4.1, 5.2).

### 파일 이름 읽는 법

- `DESIGN_DRAFT3.md`, `ANSWER_STAGE_DRAFT.md`는 이름에 DRAFT가 있지만 **현행 기록**입니다. `DESIGN_DRAFT2.md`, `questions_draft2.json`은 사용자 검토 전 버전을 남긴 것이라 **대체됨**입니다.
- `*_PROTOCOL.md`는 결과를 보기 전에 고정한 문서, `*_RESULT.md`는 결과입니다. 결과를 본 뒤 바꾼 것은 각 문서가 "측정 후 수정" 등으로 구분해 적습니다.

## 2. 입출력 규약

**원칙.** 스크립트의 입력과 중간 산출물은 실험 폴더의 `.work/`(gitignore)에 둡니다. 여러 실험이 읽는 파싱 결과와 브라우저 빌드는 `common/.work/`에 있습니다. 답변 생성·채점 모듈은 `ANSWER_WORK` 환경변수로 작업 폴더를 받습니다(`experiments/` 기준 상대 경로 또는 절대 경로, 기본 `e3-relation/.work`). `common/.work/parsed`가 없으면 파싱 단계(§3)부터 다시 해야 합니다. 저장소에 올리는 것은 **문항 ID와 점수만 담은 집계 파일**, 문항·Gold·요점 정의, 프로토콜·결과 문서입니다. 논문 본문, 원본 LLM 응답, 임베딩 캐시는 올리지 않습니다(논문별 라이선스, 크기, 제공자 약관).

### 2.1 저장소에 있는 것

| 구분 | 파일 |
|---|---|
| 문항·Gold·요점 | `common/data/questions_draft3.json`(48문항), `required_points_draft.json`, `corpus.json`(코퍼스 8편 식별자), `rq2-citation-context/data/rq2_questions.json`(12문항), `e1-chunking/data/e1_manifest_draft3.json`, `query-routing/data/queries_ai_draft.jsonl`(AI 초안, 미검수) |
| 집계 결과(본문 없음) | `e1-chunking/results/e1_results_per_question*.csv`, `ki14-math-repr/results/math_repr_per_question.csv`, `math_repr_summary.txt`, `rq2-citation-context/results/rq2_planner_plans.jsonl`(+`.meta.json`, LLM 계획 출력), `rq2-citation-context/data/rq2_c_subqueries.json`(사전 고정한 규칙의 출력) |
| 문서 | 각 폴더 `docs/`의 `*_PROTOCOL.md`, `*_RESULT.md`, `DESIGN_*`, `ANSWER_STAGE_DRAFT.md`, `KI*.md`, `RQ2_*.md`, 각 폴더의 `README.md` |

### 2.2 저장소에 없는 것과 출처

| 데이터 | 만드는 곳 | 저장 위치(로컬) | 올리지 않는 이유 |
|---|---|---|---|
| 저장한 arXiv HTML 8편 | 사용자가 직접 저장 | 사용자 지정 폴더 | 논문별 라이선스 |
| 파싱 결과 | `common/scripts/parse_html.mjs` | `common/.work/parsed/<key>.json`(수식 비교용 `parsed_before`·`parsed_ki14fix`·`parsed_rendered`와 추출기 빌드 `extractor*`, 브라우저 하네스 빌드 `bench_dist` 포함) | 논문 본문 포함 |
| 임베딩 캐시·벡터 | `baseline.mjs`, `o1.mjs`, `c1.mjs`, `batch_check.mjs`, `make_b8_cache.mjs`, `e1_embed.mjs`, `math_repr_embed.mjs` | `e3-relation/.work/emb_cache*.json`, `.work/batch_<n>.json`, `.work/batch_queries.json`, `e1-chunking/.work/e1_vectors.json`, `ki14-math-repr/.work/math_repr_vecs.json` | 크기, 본문에서 재생성 가능 |
| 검색 측정 결과 | `baseline.mjs`, `o1.mjs`, `c1.mjs`, `product_browser.mjs`(e3-relation), `rq2-citation-context/scripts/rq2_c_retrieval.mjs` | `e3-relation/.work/{baseline,o1,c1,product,rq2_c}_results*.json` | 본문 조각(chunk 키) 포함 가능, 재생성 가능 |
| 생성 입력 | `e3-relation/scripts/answer_inputs.mjs`, `rq2-citation-context/scripts/rq2_inputs.mjs`+`rq2_prepare.py`, `ki35-attribution/scripts/ki35_inputs.py` | `e3-relation/.work/answer_inputs.json`, `rq2-citation-context/.work/rq2/p0/answer_inputs.json`, `ki35-attribution/.work/ki35/{p0,v1}/` | 논문 본문 포함 |
| LLM 원본 응답 | `common/scripts/answer_run.py`(사용자 실행) | `e3-relation/.work/answer_runs.jsonl`, `rq2-citation-context/.work/rq2/p0/`, `ki35-attribution/.work/ki35/*/`(`ANSWER_WORK`로 지정) | 논문 본문 인용 가능, 제공자 약관. **저장소에는 없고(gitignore) 로컬 `.work/`에만 있습니다.** 점수만 `e3-relation/results/`로 내보냈습니다 |
| 채점 묶음·판정 | `common/scripts/answer_judge.py`, `rq2-citation-context/scripts/rq2_judge.py`, `rq2_cc_adjudication.py`, `ki35-attribution/scripts/ki35_compare.py` | `e3-relation/.work/judge/`, `rq2-citation-context/.work/rq2/p0/judge/`, `ki35-attribution/.work/ki35/` | 답변 본문 포함 |
| E1 단위·점수 | `e1-chunking/scripts/e1_units.py`, `e1_score.py` | `e1-chunking/.work/e1_units.json`, `e1_results.json` | 논문 본문 포함 |
| Qasper 데이터와 결과 | `query-routing/scripts/export_qasper.py`, `run_*.mjs` | **`query-routing/` 폴더 바로 아래**(`qasper_*.jsonl`, `results_*.json`, `cache_qasper/`) | Qasper 원본 재배포 방지(`query-routing/.gitignore`) |

**불일치 하나.** 다른 실험 폴더는 `.work/`를 쓰지만 `query-routing/`은 실행한 폴더에 `results_*.json`을 바로 씁니다. 이 스크립트들은 결과 경로를 코드에서 정하기 때문에 이번 정리에서는 바꾸지 않았습니다(§5).

## 3. 재현 절차 요약

각 단계의 명령은 폴더별 문서에 있습니다. 여기서는 순서와 의존만 적습니다.

1. **준비.** 임베딩 모델 가중치를 설치합니다(루트 `README.md` "설치와 실행" 1단계, SHA-256 검증). 논문 HTML 8편은 직접 저장합니다(`common/data/corpus.json` 참고).
2. **파싱.** `cd extension && npx vite build -c ../experiments/common/scripts/vite.extractor.config.js` → `node experiments/common/scripts/parse_html.mjs <HTML 폴더>`(puppeteer-core는 저장소 밖에 설치). 이후 모든 단계가 `common/.work/parsed`를 읽습니다.
3. **E1(RQ1).** `scripts/e1_units.py` → `scripts/e1_embed.mjs` → `scripts/e1_score.py`(`E1_RESULT.md` "재현").
4. **E3 검색 단계(RQ3).** 기준은 제품 경로(브라우저 WASM, batch 1)다: `product_browser.mjs`. Node 하네스(`baseline.mjs`, `o1.mjs`, `c1.mjs`)는 탐색 기록이며 batch 크기에 따라 수치가 다릅니다(`e3-relation/README.md`, `e3-relation/docs/DESIGN_DRAFT3.md` §10.4).
5. **E3 답변 단계.** `e3-relation/scripts/answer_inputs.mjs` → `common/scripts/answer_run.py`(실제 제공자 필요, 사용자 실행) → `common/scripts/answer_judge.py`(`packets` → 채점 → `report`).
6. **RQ2**(`rq2-citation-context/`). `scripts/rq2_c_context.py`, `scripts/rq2_c_retrieval.mjs` → `scripts/rq2_inputs.mjs` → `scripts/rq2_prepare.py` → `../common/scripts/answer_run.py` → `scripts/rq2_judge.py` → `scripts/rq2_cc_adjudication.py`(`RQ2_PROTOCOL.md` §6).
7. **KI-35·KI-14.** `ki35-attribution/docs/KI35_PROTOCOL.md`(명령 포함), `ki14-math-repr/docs/MATH_REPR_PROTOCOL.md`.
8. **보조 실험.** `query-routing/README.md`.

**자동 테스트가 있는 도구.** `common/scripts/test_*.py`(채점·입력·실행기), `rq2-citation-context/scripts/test_*.py`, `ki35-attribution/scripts/test_ki35.py`(각 `scripts/`에서 `python3 -m unittest <모듈>`), `query-routing/scripts/*.test.mjs`(`node --test`)·`test_*.py`. 실험 결과 자체를 재생성하는 테스트는 없습니다(원자료는 로컬 `.work/`에만 있습니다). E3 답변 단계는 `results/` CSV에서 P·U·X·S를 다시 계산해 보고서 표와 대조했습니다.

## 4. 고정값과 식별자

재현과 대조에 쓰는 값입니다. 값은 해당 스크립트·프로토콜에서 가져왔습니다.

| 항목 | 값 | 출처 |
|---|---|---|
| 임베딩 모델 | `multilingual-e5-small` q8(`Xenova` ONNX), `query:`/`passage:` 접두, 50자 미만 chunk 제외, k=5 | `e3-relation/README.md`, 루트 `README.md` |
| 제품 임베딩 batch | passage batch 1(브라우저 WASM). Node 하네스는 batch 16, 일부 재측정은 batch 8 | `DESIGN_DRAFT3.md` §10.1·§10.4 |
| 생성 모델 | `gpt-6-luna`, temperature=1(고정 불가), 입력당 3회, 고유 입력 107개 → 321회 | `ANSWER_STAGE_DRAFT.md` §2·§12 |
| 자동 채점 | Gemini 챗봇(사고 수준 높음), 지시문 sha `6d9189e76d92` | `ANSWER_STAGE_DRAFT.md` §11·§12 |
| RQ2 CC 지시문 | sha `5d0322715522` | `RQ2_PROTOCOL.md`, `RQ2_CC_JUDGE.md` |
| 생성 입력 sha | E3 `answer_inputs` `e03952faf6ca`, RQ2 `rq2/p0/answer_inputs.json` `15667ae4d1be`, `rq2_inputs.json` `988aef99218a` | `ANSWER_STAGE_DRAFT.md` §10, `RQ2_PROTOCOL.md` §6 |
| 난수 시드 | E1 부트스트랩·표본 `20261122`(10,000회), 수식 표현 비교 `20261122`, 실현 가능성 분석 `20261122`(5,000회), 사용자 채점 표본 `20261121` | `e1_score.py`, `math_repr_score.py`, `rq2_c_feasibility.py`, `answer_judge.py` |
| 통계 | 문항 단위 짝 부트스트랩, E1은 논문 단위 클러스터 부트스트랩 병행, 정확 부호 검정(양측), 0건 비율은 정확(Clopper–Pearson) 95% 상한 | 각 `*_RESULT.md`, `e1_score.py` |
| 파서 | `PARSER_VERSION` 4(수식 LaTeX 한 번). **E1·E3·RQ2의 수치는 수정 전 파서(3)의 텍스트로 얻었습니다** | `KI14_PARSER_FIX.md` |

## 5. 아직 정리하지 못한 것

- **E3 답변 단계만 점수 CSV를 내보냈습니다**(`e3-relation/results/`, `MANIFEST.md` 참고). RQ2(177건)·E1·KI-35 점수는 아직 `*_RESULT.md`의 기록값으로만 확인할 수 있습니다. 모델 답변·채점 원본은 로컬 `.work/`에만 있고 저장소에는 없습니다(제공자 약관·본문 포함 여부를 판단하기 전까지 올리지 않습니다). RQ2는 `rq2/p0/judge/judged.json`에 같은 구조(주 채점·CC·사용자)가 있어 같은 방식으로 내보낼 수 있으나 이번 범위에는 넣지 않았습니다.
- `query-routing/`의 출력 경로 불일치(§2.2). 스크립트가 경로를 코드에서 정하므로 바꾸려면 `--out` 옵션 도입과 문서 갱신이 필요하고, 실행으로 확인한 뒤 별도 PR에서 다루는 편이 안전합니다.
- 여러 실험이 `common/`에 의존합니다. 단위 테스트와 입력 생성 스크립트(기록된 sha와 일치)는 이 구조에서 확인했지만, 임베딩·LLM 호출이 필요한 실행은 다시 하지 않았습니다.
- RQ3 결과는 `RQ3_RESULT.md`로 요약했지만 원문은 여전히 `DESIGN_DRAFT3.md`와 `ANSWER_STAGE_DRAFT.md` 안에 있습니다.

## 6. 결과 폴더(`results/`)

- `e3-relation/results/`는 `scripts/export_results.py`로 생성하며 파일마다 생성 스크립트, 입력 sha, 만든 날짜를 적은 `MANIFEST.md`를 둡니다.
- 다른 실험의 `results/`(E1 점수 CSV, 수식 표현 비교)는 `MANIFEST.md`가 아직 없습니다. RQ2·KI-35 점수는 내보내지 않았습니다(§5).
