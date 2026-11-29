# ki35-attribution

KI-35: 근거가 여러 논문에서 올 때 모델이 내용을 다른 논문의 것으로 서술(오귀속)하는지, 프롬프트만 바꾼 변형(V1)이 이를 줄이는지 본 측정입니다. 제품 프롬프트(`server/app/prompt.py`)는 바꾸지 않았고 RQ2 프롬프트를 고르기 위한 방향 확인이며 제품 성능 주장에 쓰지 않습니다. 논문 절·RQ·폴더 대응은 `../README.md`에 있습니다.

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `docs/` | `KI35_PROTOCOL.md`(측정 전 고정, 실행 명령 포함), `KI35_RESULT.md`(결과) |
| `scripts/` | 입력 생성, 변형 비교, 단위 테스트 |
| `.work/` | 로컬 전용(gitignore). 변형별(`ki35/p0`, `ki35/v1`) 생성 입력, 원본 응답, 채점 묶음·판정 |

`data/`와 `results/`는 없습니다(고정 입력과 내보낸 점수가 없습니다).

## 구성

| 파일 | 용도 |
|---|---|
| `scripts/ki35_inputs.py` | E3 답변 입력 중 근거가 둘 이상의 논문에서 온 것만 골라 paperId를 제품과 같은 arXiv ID로 바꿉니다 |
| `scripts/ki35_compare.py` | P0 대 V1 비교와 오귀속(X) 사용자 확인 묶음 |
| `scripts/test_ki35.py` | 입력 선택·프롬프트 변형(`../common/scripts/prompt_variants.py`)·`ANSWER_WORK` 단위 테스트(LLM·네트워크 없음) |

## 실행

실험 폴더에서 실행합니다(`cd experiments/ki35-attribution`). `python3 scripts/ki35_inputs.py`로 입력을 만든 뒤 생성·채점은 `../common/scripts/answer_run.py`, `answer_judge.py`를 `ANSWER_WORK=ki35-attribution/.work/ki35/<변형>`으로 실행합니다. 명령 전체는 `docs/KI35_PROTOCOL.md`.

```bash
cd scripts && python3 -m unittest test_ki35 -v
```

## 입력·출력

- 입력: `../e3-relation/.work/answer_inputs.json`(E3 답변 입력, 본문 포함, 로컬 전용), `../common/data/corpus.json`.
- 출력과 원본 응답은 `.work/ki35/`에만 있습니다. 입력 sha `e97d51629a3e`(원본 `e03952faf6ca`)는 프로토콜에 있습니다.
