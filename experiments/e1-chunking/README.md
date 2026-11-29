# e1-chunking

RQ1(E1): 논문 구조를 반영한 청킹이 고정 길이 청킹보다 유효한 근거 검색에 도움이 되는지 **검색 수준**에서 비교한 실험입니다(LLM 호출 없음). 문항 28개와 RQ2 보강 12문항, 한 모델·한 코퍼스(5편)의 탐색 평가이며 제품 성능 주장에 쓰지 않습니다. 논문 절·RQ·폴더 대응은 `../README.md`에 있습니다.

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `docs/` | `E1_PROTOCOL.md`(측정 전 고정), `E1_RESULT.md`(결과) |
| `scripts/` | 단위 생성, 임베딩, 채점, 진단 스크립트 |
| `data/` | `e1_manifest_draft3.json`(arm·문항 식별자. Gold 본문·키 span 발췌는 없음) |
| `results/` | 문항별 hit CSV(`e1_results_per_question*.csv`, 본문 없음). 접미사는 문항 변형(`_3a`, `_3b`)과 임베딩 batch 1 재측정(`_batch1`) |
| `.work/` | 로컬 전용(gitignore). 검색 단위, 벡터, 문항 본문(Gold text, 키 span) |

## 구성

| 파일 | 용도 |
|---|---|
| `scripts/e1_units.py` | arm별 검색 단위 생성. 논문 본문을 쓰므로 출력은 `.work/e1_units.json` |
| `scripts/e1_embed.mjs` | 단위와 질문을 `multilingual-e5-small` q8로 임베딩(`.work/e1_vectors.json`) |
| `scripts/e1_score.py` | 검색 수준 채점(`E1_PROTOCOL.md` 실행 사양 구현), 부트스트랩 |
| `scripts/structure_probe.py` | Gold의 키 span이 한 chunk 안에 드는지 보는 구조 진단 |
| `scripts/validate_key_spans.py` | 키 span 유효성 검사 |

## 실행

실험 폴더에서 실행합니다(`cd experiments/e1-chunking`). 순서와 옵션은 `docs/E1_RESULT.md` "재현"에 있습니다.

```bash
python3 scripts/e1_units.py
node scripts/e1_embed.mjs [--batch N --out 파일]
python3 scripts/e1_score.py [--vectors 파일] [--questions 파일] [--tag 접미사]
```

## 입력·출력

- 입력: `../common/.work/parsed/`(논문 본문 파싱 결과), `.work/e1_questions_draft*.json`(문항 본문). 둘 다 로컬 전용이라 저장소만으로는 실행되지 않습니다.
- 저장소에 있는 결과: `results/`의 문항별 CSV. 요약 수치와 해석은 `docs/E1_RESULT.md`.
