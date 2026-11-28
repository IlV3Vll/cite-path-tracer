# query-routing 실험

질문 유형 판별과 근거 개수 선택(Adaptive-k)이 이 프로젝트의 모델(`multilingual-e5-small` q8)·언어(한국어 포함)·
규모(논문 한 편, chunk 수십–100여 개)에서 동작하는지 확인하는 **별도 측정**이다. `docs/03` 평가 설계에는 포함하지 않는다. 결과는 제품 성능 주장에 쓰지 않는다. 논문 5.1의 보조 실험(BM25 대 Dense, 한영 질의, 계획기, 제목 접두)과 RQ2의 C'' 검증(Qasper)이 이 폴더의 도구를 쓴다. 논문 절과의 대응은 `../README.md`에 있다.

> **읽는 법.** 아래 표의 "상태" 열과 계획기 절의 "실제 모델로는 한 번도 실행하지 않았다"는 문장은 초기 기록이다. 이후 Qasper 실측과 `gpt-6-luna`로 한 계획기 평가가 있었고(`docs/05_IMPLEMENTATION_STATUS.md` §6, KI-26, `../rq2-citation-context/docs/RQ2_C2_RESULT.md`), 이 표는 그에 맞춰 갱신하지 않았다. 결과 파일(`results_*.json`, `qasper_*.jsonl`, `cache_qasper/`)은 **이 폴더 바로 아래**에 생성되고 커밋하지 않는다(`.gitignore`). 다른 실험 폴더가 쓰는 `.work/`와 다르다(`../README.md` §2.2).

## 폴더 구성

| 위치 | 내용 | 저장소 |
|---|---|---|
| `scripts/` | 스크립트와 단위 테스트(`*.test.mjs`, `test_*.py`) | 있음 |
| `data/` | 입력 데이터(`queries_ai_draft.jsonl`) | 있음 |
| 이 폴더 바로 아래 | 내려받은 Qasper 데이터와 결과(`qasper_*.jsonl`, `results_*.json`, `cache_qasper/`) | 없음(gitignore) |

다른 실험 폴더와 달리 `docs/`, `results/`, `.work/`가 없다(스크립트가 경로를 코드에서 정한다. `../README.md` §2.2). 명령은 이 폴더(`experiments/query-routing`)에서 실행한다. 아래 표의 파일명은 `scripts/`(질문 데이터는 `data/`) 안의 이름이다.

## 구성

| 파일 | 용도 | 상태 |
|---|---|---|
| `export_qasper.py` | Qasper(allenai/qasper, CC-BY-4.0) 부분집합을 JSONL로 내보냄. **사용자 환경에서 실행** | 모의 구조 테스트(4건)만 통과. 실제 데이터 미실행 |
| `run_adaptive_k.mjs` | 고정 k / 상대 임계 / Adaptive-k 비교. 근거 개수(1, 2-3, 4+)별 recall·precision·hit·전송 글자 | 모의 데이터로 파이프라인만 확인. 실제 결과 없음 |
| `adaptive_k.mjs`, `adaptive_k.test.mjs` | 선택 전략. Adaptive-k는 논문 설명을 보고 구현(공식 코드와 미대조) | 단위 테스트 5건 |
| `queries_ai_draft.jsonl` | 유형 판별용 질문 후보 89개. **AI 초안, 사람 검수 전**(`reviewed:false`) | dev/test 분할 포함 |
| `run_router_prototypes.mjs` | e5 중심점·kNN으로 유형 판별 1차 확인(dev로 만들고 test로 평가) | 아래 참고 |
| `run_retrieval_variants.mjs` | 질문 원문 검색에서 섹션 제목 접두 임베딩·이웃 확장(같은 섹션 다음 문단)을 같은 근거 수의 고정 K와 짝 부트스트랩으로 비교. `--ko`로 번역 30건도 평가 | 실험 O(05 문서). 결과는 `results_variants_*.json`(커밋하지 않음) |

## 실행

```bash
# 1) 사용자 환경 (허브 접속 가능한 곳)
pip install datasets
python scripts/export_qasper.py --split validation --papers 50 --out qasper_validation_50.jsonl
#   마지막 줄의 "evidence matched/total" 일치율을 먼저 확인한다.

# 2) 모델이 extension/public/models/ 에 있는 환경
node scripts/run_adaptive_k.mjs qasper_validation_50.jsonl --gold first
node scripts/run_adaptive_k.mjs qasper_validation_50.jsonl --gold union
node scripts/run_router_prototypes.mjs data/queries_ai_draft.jsonl
```

## 설계상 주의

- 분할은 질문이 아니라 **논문 기준**이다(Qasper의 train/validation/test 분할을 유지). 임계값·여유분은 개발 분할에서 정하고 평가는 test에서만 한다.
- `--gold first`는 첫 번째 답변 가능 주석의 근거, `union`은 주석자 전체의 합집합이다. 합집합은 정답이 많아져 recall이 낮게 나온다. 둘 다 보고한다.
- 근거는 단락 텍스트의 정확 일치로 chunk에 매핑하고, 그림·표 근거는 제외한다. 길이 규칙(50자)으로 걸러진 정답 chunk 수는 출력에 남는다.
- Qasper는 영어 전용이고 정보 탐색형 질문이라 잡담·전체 요약형·한국어를 다루지 않는다. 그 부분은 `queries_ai_draft.jsonl`과 번역 표본으로 본다.
- 질문 후보는 한 작성자(AI)가 써서 문체가 균질하다. 유형 판별 정확도는 낙관적일 수 있다.


## 질의 계획기(`/v1/plan`) 평가 — 사용자 환경에서 실행

계획기(`server/app/planner.py`)가 실제 LLM에서 어떻게 동작하는지 재는 스크립트다. **이 저장소 환경에서는 LLM에 접속할 수 없어 실제 모델로는 한 번도 실행하지 않았다.**
스텁 계획기와, 정규식으로 만든 가짜 OpenAI 호환 서버(오라클)로 배선만 확인했다. 그 수치는 평가 결과가 아니다.

| 파일 | 용도 |
|---|---|
| `eval_planner.py queries` | 질의 140개의 행동(retrieve / no_retrieval)·scope·질의 수 정확도, 지연. `mock_history`를 이력으로 넣어 후속 질문도 평가(서버 코드의 계획기를 직접 호출) |
| `export_eval_inputs.mjs` | Qasper에서 단일 질문과 합성 복합 질문(두 질문 + "Also,") 입력을 내보냄(모델 불필요) |
| `eval_planner.py plans` | 위 입력의 계획을 LLM으로 생성해 `plans_eval.jsonl`로 저장 |
| `run_planned.mjs` | 저장된 계획으로 검색해 recall 측정. 질문 그대로 고정 k, joint, 이상적 분할과 비교. LLM 호출 없음 |
| `eval_planner.py http` | 실행 중인 서버의 `/v1/plan` 종단 지연·실패율(`needs_history` 질문 제외) |
| `qasper_eval_common.mjs`, `test_eval_planner.py` | 공용 함수, 라벨·요약 단위 테스트 |

### 실행 순서

```bash
cd experiments/query-routing
# 준비: server/.env에 LLM_API_KEY(필요하면 LLM_MODEL, LLM_BASE_URL). 서버 실행 환경과 같은 모델을 써야 한다.
pip install -r ../../server/requirements.txt   # 이미 했다면 생략

# A) 질의 140개 (후속 질문 포함, 약 140회 호출)
python scripts/eval_planner.py queries --queries data/queries_ai_draft.jsonl --out planner_queries_results.json

# B) Qasper 검색 성능 (약 230회 호출: 단일 169 + 복합 64)
node scripts/export_eval_inputs.mjs qasper_validation_50.jsonl --out eval_inputs.jsonl
python scripts/eval_planner.py plans --inputs eval_inputs.jsonl --out plans_eval.jsonl
node scripts/run_planned.mjs qasper_validation_50.jsonl plans_eval.jsonl --gold first --cache cache_qasper [--tag 모델별_이름]
node scripts/run_planned.mjs qasper_validation_50.jsonl plans_eval.jsonl --gold union --cache cache_qasper [--tag 모델별_이름]

# C) 서버 종단 지연·실패율 (서버를 실제 LLM으로 띄운 뒤)
python scripts/eval_planner.py http --base-url http://127.0.0.1:8000 --queries data/queries_ai_draft.jsonl --out planner_http_results.json
```

`run_planned.mjs`는 `--tag luna`를 주면 `results_planned_first_luna.json`처럼 저장해 모델별 결과가 덮어쓰이지 않는다. `<plans>.meta.json`이 있으면 계획 생성 모델 정보를 결과의 `plannerMeta`에 넣는다.

### 제공자 한도와 속도 조절

기본으로 동시성 1과 속도 조절(`--rpm 25 --tpm 7000`)이 켜져 있다. 1분 창에서 요청 수와 *추정* 토큰 수가 한도를 넘지 않도록 호출 전에 기다린다.
토큰 추정은 프롬프트 글자 수/1.6 + 출력 220(`--est-output-tokens`, `--chars-per-token`)이다. 사용자 실측(이전 프롬프트, 입력 621·출력 220토큰)에서 역산한 값이라 프롬프트를 바꾸면 달라진다.
Groq 무료 `openai/gpt-oss-120b`(30 RPM, 8K TPM, 1K RPD, 200K TPD)의 여유 있는 값이고, 한도가 다른 키를 쓰면 바꾼다. 끄려면 `--no-throttle`.

- 병목은 요청 수(30 RPM)가 아니라 분당 토큰(8K)이다. 호출당 약 840토큰(보강 전 프롬프트)이면 분당 약 9회, 보강한 프롬프트는 입력이 늘어 약 1,100토큰으로 추정되어 분당 약 6–7회다. 140개는 5분이 아니라 20분 안팎이다.
- 일일 토큰 한도(TPD 200K)는 자정에 한꺼번에 초기화되지 않고 **연속으로 채워지는 것으로 보인다**(2026-11-18 429 응답: Limit 200000, Used 199628, Requested 1187, "5m52s 뒤 재시도".
  부족분 (1187-372)토큰을 200000/86400 ≈ 2.31토큰/초로 나누면 352초라 응답과 일치). 그러면 바닥난 뒤의 지속 처리량은 분당 약 139토큰, 호출당 약 1,150토큰이면 8분에 한 번 수준이다.
  140회(약 160K 토큰)를 채우는 데 약 19시간이 걸린다. 속도 조절로는 풀 수 없고, 기다리거나 한도가 더 높은 경로가 필요하다.
  `RateLimitError`가 연속 5번 나면 남은 항목을 건너뛰고(`SkippedAfterRateLimit`) 결과를 저장한다. 같은 명령에 `--retry-from <이전 결과>`를 붙이면 계획이 있는 항목은 두고 나머지만 돌린다.
  (queries는 JSON, plans는 jsonl, http는 JSON.) 오류 문구는 결과의 `error_detail`에 남는다(조직 ID는 가림).
- http 모드는 클라이언트 쪽에서만 조절한다. 서버가 `no_retrieval`이면 직접 답변을 한 번 더 부르므로, 답변 호출은 800토큰으로 추정해 창에 더한다.
- Groq는 gpt-oss-120b에 프롬프트 앞부분 캐시를 자동 적용하고 캐시된 토큰은 한도에서 빠진다(공식 문서). 계획기의 고정 시스템 프롬프트가 해당될 수 있으나 최소 길이 조건과 적용 여부는 확인하지 못했다. 응답의 `usage.prompt_tokens_details.cached_tokens`로 볼 수 있다.
- 한도에 걸리지 않아도 SDK가 429를 자동 재시도하면 지연이 늘어난다. 지연 분포는 `RateLimitError`가 0건인 실행만 쓴다.

### 다른 제공자·모델로 돌릴 때

먼저 `python scripts/eval_planner.py ping`으로 연결을 확인한다. 계획기와 같은 요청(temperature 0, max_tokens 1024)을 2번 보내 성공 여부, 사용량(입력·캐시·출력·추론 토큰), 한도 헤더, 파싱된 계획을 출력한다(키는 출력하지 않는다).
모델과 주소는 `--llm-model`, `--llm-base-url` 옵션(queries·plans·ping)으로 바꿀 수 있고 키는 항상 환경변수 `LLM_API_KEY`로 준다(셸 기록에 남지 않게).
`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`을 **평가를 돌리는 셸의 환경변수로만** 지정한다(`server/.env`는 환경변수가 없을 때만 쓰이고, 섞이지 않게 `.env`는 건드리지 않는다).
결과(queries는 `config`, plans는 `<out>.meta.json`)에 모델 이름과 제공자 호스트(키는 제외)가 남는다. **모델이 다른 결과끼리는 수치를 비교하거나 제품 계획기 성능으로 읽지 않는다.**
http 모드는 서버가 쓰는 모델이 기록되지 않으니 결과 파일 이름에 직접 적는다. 제공자가 바뀌면 `--rpm`, `--tpm`(또는 `--no-throttle`)도 그 제공자의 한도로 바꾼다.
OpenAI 신형(추론) 모델은 `max_tokens` 대신 `max_completion_tokens`만 받고 temperature는 1만 허용한다(실제 400 확인). `LLM_TOKEN_PARAM=max_completion_tokens`, `LLM_TEMPERATURE=1`로 맞춘다. `ping`이 실제로 보내는 파라미터를 먼저 출력한다. 환경변수는 `server/.env`에 써도 되지만(실제 환경변수가 있으면 그 값이 우선) 서버를 같은 `.env`로 띄우면 서버도 그 모델을 쓰므로 주의한다.

처음에는 `--limit 10`으로 비용과 형식을 확인한다. 임베딩 캐시(`--cache`)는 `run_adaptive_k.mjs`와 같은 키라 재사용된다.
반환할 파일: `planner_queries_results.json`, `plans_eval.jsonl`, `results_planned_first.json`, `results_planned_union.json`, `planner_http_results.json`.

### 무엇을 읽는가

- **A) `summary.action_accuracy`**와 함께 두 오류를 따로 본다. `needed_evidence_but_skipped`(근거가 필요한데 근거 없이 답함)는 답변 신뢰도에 직접 영향을 주므로
  `no_evidence_needed_but_retrieved`(근거가 필요 없는데 검색·전송함)보다 비싸다. 정답이 정책에 달린 3건(fu-06–08)과 복합 2건(mx2-02, mx2-03)은 정확도에서 빼고 `review`에 생성된 질의를 남긴다.
  후속 질문의 재작성 품질은 `review`의 `queries`와 `resolved_query(참고 정답)`를 사람이 비교한다(자동 채점 없음).
- **B) 단일 질문**: planner가 질문 그대로 고정 5와 같은 근거 수에서 recall이 떨어지면(질의 재작성이 검색을 해치면) 계획 단계의 이득이 없다. `status`의 `fallback`·`no_retrieval` 비율도 함께 본다
  (Qasper 질문은 모두 논문 근거가 필요하므로 `no_retrieval`은 오류).
- **B) 복합 질문**: planner가 `ideal-split`(사람이 나눴다고 가정한 상한)에 얼마나 가까운지, 같은 근거 수의 `joint`보다 나은지 본다.
- **scope 사후 재라벨**: `mixed-05`·`cm-global-02`·`cm-global-03`(섹션을 가리키는 질문)과 `adjacent_unanswerable-02`·`-08`(후속 연구)은 결과를 본 뒤 두 scope를 모두 허용하도록
  `scope_candidates`를 달았다(`label`은 그대로). `summary`에 엄격 값(`scope_accuracy_among_retrieve`)과 완화 값(`scope_accuracy_relaxed(사후 재라벨 허용)`)을 둘 다 남기며,
  결과를 본 뒤 라벨을 바꾼 것이므로 보고할 때 두 값을 함께 적는다. 저장된 결과는 LLM 호출 없이 `python scripts/eval_planner.py rescore --results <queries 결과> --queries data/queries_ai_draft.jsonl`로 다시 채점한다.
- k 표(`planner.py`의 `K_BY_QUERY_COUNT`)는 LLM을 다시 부르지 않고 `--k-table "1:5,2:5,3:3,4:2"`로 바꿔 재계산할 수 있다. 값은 이 결과로 정한다(지금 값은 임시).
- 한계: 질문은 영어 Qasper와 한국어 AI 초안이며 한 작성자가 썼다. scope(global)의 효과(초록 부착)는 Qasper로 잴 수 없다(정보 탐색형 질문뿐).

### Decisions 하이브리드 계획기와 Flex (PROPOSED, 2026-11-18)

**실제 제공자로는 실행하지 못했다.** 가짜 OpenAI 호환 서버로 배선(요청 형태, 경로 기록, 요약)만 확인했다.

- `--planner decisions`: 분류(action, scope, 이전 대화 의존, 복합)는 OpenAI Decisions API(`POST /v1/decisions`, 문서상 `gpt-6-luna`만 지원),
  질의 생성이 필요한 질문(의존·복합 확률이 문턱 이상)과 Decisions 오류만 기존 생성형 계획기가 맡는다. 구현은 `server/app/decider.py`.
  나머지 질문은 질문 원문이 질의가 된다(KI-28과 같은 질문 재작성 손실이 없고 생성 호출도 없다).
- 사용자 환경에서 실행: `LLM_API_KEY`(OpenAI 키)와 `--no-throttle`(기본 속도 조절은 Groq 한도 기준). 결과 행의 `trace`에 `path`(`decisions`|`generative`)와
  분류 확률이 남고, 요약의 `paths`에 경로별 개수와 지연이 나온다. `paths.decisions.latency_s`가 분류만 한 질문의 지연이다.
- 문턱 값(`--th-no` 0.7, `--th-global` 0.5, `--th-depends` 0.3, `--th-compound` 0.3)은 임시 값이다. **dev 분할에서만** 바꿔 보고 test 분할에서 한 번 확인한다.
  같은 질의 140개와 Qasper(`plans` → `run_planned.mjs`)로 생성형 계획기(실험 M·N)와 같은 지표를 비교한다. 지연은 생성형과 같은 방식(동시성 1, 표준 처리)으로 잰다.
- 단일 질문의 Qasper recall은 질문 원문이 질의가 되므로 fixed-5(.592)와 거의 같아야 한다. 다르면 배선 오류나 의존·복합 판정에 따른 생성형 경로 때문이니 `paths`를 먼저 본다.
- Flex(`LLM_SERVICE_TIER=flex`, 필요하면 `LLM_FLEX_FALLBACK=1`): 비용을 줄이는 대신 느리다. 평가 결과 메타에 `service_tier`가 남는다. **지연을 재는 실행에는 쓰지 않는다.**

### 알려진 주의

- 임베딩을 배치(패딩)로 돌리면 단독 실행과 벡터가 최대 약 0.014 달라진다(q8). 제품은 질의를 하나씩 임베딩하며 `run_planned.mjs`도 그렇다.
  이전 `run_compound.mjs`(세 문장을 한 배치로 임베딩)의 복합 질문 수치는 이 차이로 `run_planned.mjs`의 같은 조건 수치와 1–3쌍(64쌍 중) 어긋난다. 둘을 섞어 비교하지 않는다.
