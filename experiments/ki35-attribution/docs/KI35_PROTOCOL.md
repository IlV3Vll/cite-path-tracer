# KI-35 측정 프로토콜 (결과를 보기 전에 고정)

상태: 실험용(`claude/wip`). 제품 프롬프트(`server/app/prompt.py`)는 바꾸지 않는다. 이 문서의 결과는 제품 성능 주장이 아니라 RQ2 프롬프트를 고르기 위한 방향 확인이다.
제안서: Claude 프로젝트 `claude/07_KI35_ATTRIBUTION_PROPOSAL.md`. 범위는 결정에 따라 V1까지(V2 현재 논문 표시, V3 논문 제목 전송은 전송 범위·API 계약 변경이라 승인 전에는 하지 않는다).

## 1. 비교 대상

| 변형 | 내용 | 프롬프트 sha |
|---|---|---|
| P0 | 제품 프롬프트 그대로 | `dd5c2f046a5d` |
| V1 | 시스템 프롬프트 규칙 6만 구체화하고 근거 블록을 논문 ID별로 묶음(머리말 `## 논문 {id} (근거 …)`만 추가, 근거 한 건의 본문 형식은 P0와 같다) | `3071d791e50b` |

V1 문구는 이 문서를 쓴 뒤 바꾸지 않는다. 바뀌면 sha가 달라지므로 측정을 처음부터 다시 한다.

## 2. 입력

- E3 답변 단계 입력 180개 중 근거에 논문 ID가 2개 이상 섞인 입력 55개(고유 52개, 출처 sha `e03952faf6ca`). 단일 논문 근거는 논문 구분이 필요 없어 제외한다. 선정 규칙은 `ki35_inputs.py`에 있고 결과를 보고 고르지 않았다.
- 논문 ID는 E3 약어(`core`, `SC` 등)에서 제품과 같은 arXiv ID로 바꿨다(근거·참고문헌 모두). Gold의 논문 키도 같은 ID로 바꿔 D2를 계산한다.
- 생성 모델과 환경 변수(`GENERATOR=openai`, `LLM_MODEL`, `LLM_TEMPERATURE` 등)는 E3 답변 단계와 같게 두고 두 변형에 똑같이 적용한다(`gpt-6-luna`, 반복 3회). 실행 때 쓴 값은 `answer_runs.jsonl`의 응답 `model` 필드로 남는다. 변형마다 고유 입력 52개 × 3회 = 156회, 합계 312회.
- 생성은 `/v1/plan`을 거치지 않는다(E3 답변 단계와 같은 방식). 즉 제품 경로 전체가 아니라 `/v1/chat` 프롬프트만 비교한다.

## 3. 채점

- 채점 지시문은 E3 답변 단계와 같다(sha `6d9189e76d92`, 바꾸지 않는다). 두 변형 모두 같은 지시문, 같은 채점 모델(Gemini 4 Neon)로 채점한다.
- 채점자에게 보이는 근거는 두 변형 모두 P0 형식(`format_evidence`)이다. V1의 묶음 머리말은 채점자에게 보이지 않는다. 답변 자체에 변형 표시는 없다.
- 재채점·사용자 24개 표본은 만들지 않는다(`packets --no-sample`). 대신 아래 오귀속(X) 사용자 확인을 한다.

## 4. 지표와 단위

- P(필수 요점 재현), U(근거 밖 단정 건수), X(오귀속 여부), 과잉 거절(Gold가 근거에 있고 S5가 아닌데 근거 부족이라고 답함), D2(Gold chunk 인용).
- 분석 단위는 고유 입력이다. 반복 3회를 입력별로 평균한 뒤 변형 간 쌍체로 비교한다. 같은 입력이 여러 문항·조건에 쓰였더라도 한 번만 센다.
- 쌍체 비교는 정확 부호검정(동점 제외)으로 요약하되 유의성을 주장하지 않는다. 입력 52개와 반복 3회로는 작은 차이를 가를 수 없다.
- S5는 규칙 6(근거 부족 표시)의 모호함 때문에 U·X만 주 지표로 본다(E3 답변 단계 결정과 같다).

## 5. 채택 규칙 (네 조건을 모두 만족할 때만 V1을 RQ2 프롬프트로 쓴다)

1. X=1 답변 수: V1이 P0보다 적다. 사용자 확인이 있으면 확인으로 확정된 수로 비교한다.
2. P: 입력 단위 쌍체에서 V1이 낮은 입력 수가 높은 입력 수보다 많지 않다.
3. U: 입력 단위 쌍체에서 V1이 높은 입력 수가 낮은 입력 수보다 많지 않다.
4. 과잉 거절 답변 수: V1이 P0보다 많지 않다.

하나라도 어긋나면 현행(P0) 프롬프트로 RQ2를 진행한다. 판정은 `python3 scripts/ki35_compare.py compare`가 계산하며 사람이 결과를 보고 조건을 바꾸지 않는다. 어긋남이 경계(예: 입력 한두 개 차이)일 때는 숨기지 않고 그 사실을 보고하고, 채택 여부는 사용자가 결정한다.

## 6. 오귀속(X) 사용자 확인

- Gemini가 X=1로 판정한 답변 전부(두 변형 합쳐서)와 X=0 답변 10개를 무작위로 섞어 변형을 숨기고 `xcheck.md`로 만든다(시드 고정, 키는 `xcheck_key.json`).
- 사용자가 항목마다 오귀속 여부(0/1)를 채점 지시문 규칙 5와 같은 기준으로 판단해 `xcheck_user.json`에 저장한다.
- 한계: X=0 표본은 10개뿐이라 채점자가 놓친 오귀속의 비율을 거칠게만 보여 준다. 확인으로 확정된 수는 Gemini가 플래그한 답변 안에서만 줄어들 수 있다. 또 V1 답변은 논문 ID를 더 자주 적을 가능성이 높아 사용자가 문체로 변형을 짐작할 수 있다(완전한 눈가림이 아니다).

## 7. 알려진 한계 (결과를 해석할 때 함께 적는다)

- 오염: 프롬프트 작성자(Claude)는 오귀속 유형 세 가지를 알고 있었고, 평가 문항이 개발에 쓴 E3의 같은 48문항이다. 일반화 가능한 개선이 아니라 이 문항 집합에서의 방향 확인이다.
- 합성이 아닌 실제 생성이지만 문항 수가 적고, 한 모델(`gpt-6-luna`)과 한 채점 모델에만 해당한다.
- 이 측정은 서버 프롬프트만 바꾼 결과다. 근거에 현재 논문 표시를 더하는 V2, 논문 제목을 보내는 V3, 계획기에 메타데이터를 보내는 방안은 측정하지 않았다.
- 오귀속이 줄어도 그 원인이 "묶음 표시"인지 "규칙 6 문구"인지는 이 설계로 분리되지 않는다(두 변경을 한 변형으로 묶었다).
- 결과는 제품 성능 주장이 아니며 PR 본문과 구현 현황에는 위 한계와 함께 옮긴다.

## 8. 실행 순서 (사용자 실행: 이 환경에서는 실제 제공자를 호출할 수 없다)

```bash
cd experiments/ki35-attribution   # answer_*.py는 ../common/scripts에, 입력 원본(answer_inputs.json)은 ../e3-relation/.work에 있다
python3 scripts/ki35_inputs.py                                   # .work/ki35/{p0,v1}/answer_inputs.json 생성(이미 있으면 생략)
ANSWER_WORK=ki35-attribution/.work/ki35/p0 python3 ../common/scripts/answer_run.py --variant p0 --reps 3 --dry-run   # 먼저 개수 확인
ANSWER_WORK=ki35-attribution/.work/ki35/p0 python3 ../common/scripts/answer_run.py --variant p0 --reps 3
ANSWER_WORK=ki35-attribution/.work/ki35/v1 python3 ../common/scripts/answer_run.py --variant v1 --reps 3
ANSWER_WORK=ki35-attribution/.work/ki35/p0 python3 ../common/scripts/answer_judge.py packets --no-sample
ANSWER_WORK=ki35-attribution/.work/ki35/v1 python3 ../common/scripts/answer_judge.py packets --no-sample
# 각 변형의 .work/ki35/<변형>/judge/ 묶음을 Gemini에 넣어 결과를 같은 디렉터리의 judge/out/에 저장
ANSWER_WORK=ki35-attribution/.work/ki35/p0 python3 ../common/scripts/answer_judge.py parse     # 빠진 항목은 retry로 채운다
ANSWER_WORK=ki35-attribution/.work/ki35/v1 python3 ../common/scripts/answer_judge.py parse
python3 scripts/ki35_compare.py xcheck                           # .work/ki35/xcheck.md 생성 → 사용자가 xcheck_user.json 작성
python3 scripts/ki35_compare.py compare
```

키는 환경 변수로만 읽고 출력·저장하지 않는다. 원시 결과(`.work/`)는 저장소에 올리지 않는다(.gitignore).
