# RQ2 C' 후보 2 — 실제 계획기(LLM) 분해 단계 실행 방법 (사용자 실행)

목적: 제품의 검색 계획기(`gpt-6-luna`, 생성형, 제품 프롬프트)가 RQ2 질문 12개를 어떻게 나누는지 만든다. 생성(답변)은 하지 않는다. 호출 36회(12문항 × 3회, temperature 1이라 반복).
이 단계의 결과로 인용 대상 논문 안 검색 순위만 측정하고(이 환경에서 LLM 호출 없이 실행), 그 결과를 보고 답변 생성 여부를 정한다.

## 입력
`experiments/rq2-citation-context/data/rq2_planner_inputs.jsonl` (36줄, 줄마다 `{key, text, kind}`; key는 `R01.1`처럼 문항.반복). 질문 원문만 들어 있고 Gold·논문 정보는 없다(이력 없음 = 제품의 첫 질문과 같음).

## 실행 (PowerShell 예)
```powershell
cd experiments\rq2-citation-context   # 결과는 이 폴더의 .work\에 쓴다(스크립트는 ..\query-routing\scripts\에 있다)
$env:LLM_API_KEY="..."            # 출력·저장하지 않는다
$env:LLM_MODEL="gpt-6-luna"
$env:LLM_BASE_URL="https://api.openai.com/v1"
$env:LLM_TOKEN_PARAM="max_completion_tokens"
$env:LLM_TEMPERATURE="1"
python ..\query-routing\scripts\eval_planner.py plans --inputs ..\rq2-citation-context\data\rq2_planner_inputs.jsonl --out .work\rq2_planner_plans.jsonl --planner llm --no-throttle --concurrency 4
```
- 먼저 `python ..\query-routing\scripts\eval_planner.py ping`으로 모델이 계획 호출을 받는지 확인해도 된다(기존 사용법).
- 끝나면 `.work\rq2_planner_plans.jsonl`(36줄)과 `.work\rq2_planner_plans.jsonl.meta.json`을 보내 주세요.
- 이 단계는 제품 서버·`/v1/plan`을 거치지 않고 계획기 클래스를 직접 호출한다(지연이 아니라 분해만 본다). 같은 모델·프롬프트로 `PLANNER_MODE=generative`(기본)와 같다.

## 그 뒤(이 환경, LLM 호출 없음)
```
node ../rq2-citation-context/scripts/rq2_c_retrieval.mjs --mode plan --plans .work/rq2_planner_plans.jsonl --out .work/rq2_c_plan.json            # 제품처럼 질의 전부를 교대 병합, 앞 5개
node ../rq2-citation-context/scripts/rq2_c_retrieval.mjs --mode plan --plans .work/rq2_planner_plans.jsonl --last-only --out .work/rq2_c_plan_last.json   # 보조: 마지막 질의만
```
- 사전 등록: 주 결과는 앞 5개(근거 예산이 C와 같음)의 Gold hit, 보조는 `--last-only`와 병합 전체. `global` 질의에는 제품 규칙대로 초록 chunk가 앞에 붙는다(인용 대상 논문의 초록, 그 효과는 hit 표에 따로 표시).
- 모든 비교는 12문항 기술 통계이고 변형을 고르는 용도가 아니다.
