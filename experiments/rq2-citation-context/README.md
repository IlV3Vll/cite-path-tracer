# rq2-citation-context

RQ2(E2): 인용 맥락을 구분해 근거로 주면 답변이 나아지는지, 그리고 인용 대상 논문 안 검색(조건 C 계열)의 병목이 어디인지 본 실험입니다. 12문항·한 모델·한 채점자의 탐색 평가이며 제품 성능 주장에 쓰지 않습니다. 논문 절·RQ·폴더 대응은 `../README.md`에 있습니다.

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `docs/` | 프로토콜(`RQ2_PROTOCOL.md`, `RQ2_C2_PROTOCOL.md`), 결과(`RQ2_RESULT.md`, `RQ2_C_PRIME_RESULT.md`, `RQ2_C2_RESULT.md`), 진단(`RQ2_C_FEASIBILITY.md`, `RQ2_C_RETRIEVAL_DIAG.md`), 채점 지시(`RQ2_CC_JUDGE.md`), 사용자 실행 안내(`RQ2_C_PRIME_RUN.md`) |
| `scripts/` | 입력 생성, 검색 측정, 채점, 진단 스크립트와 단위 테스트(`test_*.py`) |
| `data/` | 문항(`rq2_questions.json`), 계획기 입력(`rq2_planner_inputs.jsonl`), 사전 고정한 규칙의 출력(`rq2_c_subqueries.json`) |
| `results/` | LLM 계획기 출력(`rq2_planner_plans.jsonl`, `.meta.json`) |
| `.work/` | 로컬 전용(gitignore). 생성 입력, 원본 LLM 응답, 채점 묶음·판정, 검색 순위 |

## 구성

| 파일 | 용도 |
|---|---|
| `scripts/rq2_candidates.py` | 코퍼스 안 인용 관계와 인용 chunk 후보 정리(문항·Gold를 정하지 않음) |
| `scripts/rq2_c_context.py` | 조건 C 질의용 인용 맥락 추출 |
| `scripts/rq2_c_retrieval.mjs` | 인용 대상 논문 안 검색(제품 `searchTrail`, 브라우저 WASM) |
| `scripts/rq2_c_rank_diag.py`, `rq2_c_feasibility.py`, `rq2_c_plan_diag.py`, `rq2_c2_tctx_hind.py` | C 계열 검색 진단·실현 가능성·C' C'' 보조 측정(탐색) |
| `scripts/rq2_c_subqueries.py` | C' 후보 2의 하위 질의 생성(오프라인, 사전 등록) |
| `scripts/rq2_inputs.mjs`, `rq2_prepare.py` | 조건별 `/v1/chat` 입력 생성과 생성 실행기용 변환 |
| `scripts/rq2_judge.py`, `rq2_cc_instructions.py`, `rq2_cc_adjudication.py` | Gemini 채점 묶음·파서·보고, CC 지시문, CC 사용자 판정 시트 |
| `scripts/test_rq2_*.py` | 입력 형식·채점 흐름·CC 지시문 단위 테스트 |

## 실행

실험 폴더에서 실행합니다(`cd experiments/rq2-citation-context`). 생성은 공용 모듈을 씁니다(`ANSWER_WORK=rq2-citation-context/.work/rq2/p0 python3 ../common/scripts/answer_run.py …`). 순서와 명령은 `docs/RQ2_PROTOCOL.md` §6, C' 계획기 실행은 `docs/RQ2_C_PRIME_RUN.md`.

```bash
cd scripts && python3 -m unittest discover -p "test_*.py"
```

`test_rq2_judge.py`는 `.work/rq2/p0`가 없으면 건너뜁니다.

## 입력·출력

- 입력: `../common/.work/parsed/`(파싱 결과), `../common/data/corpus.json`. 로컬 전용이라 저장소만으로는 실행되지 않습니다.
- 생성 실행기와 채점 모듈은 `../common/scripts/answer_*.py`. 원본 LLM 응답과 채점 원자료는 `.work/`에만 있습니다.
- 입력 sha(`rq2_inputs.json` `988aef99218a`, `rq2/p0/answer_inputs.json` `15667ae4d1be`)는 `docs/RQ2_PROTOCOL.md` §6에 있습니다.
