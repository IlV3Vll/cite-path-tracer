# ki14-math-repr

KI-14: 파서가 수식을 렌더링 글자와 LaTeX로 두 번 추출하던 문제를 고친 뒤, chunk 텍스트에 수식을 어떻게 남길지(수정 전 DBL, LaTeX TEX, 렌더링 글자 RND) 검색 수준에서 비교한 실험입니다(LLM 호출 없음). 기존 48문항·Gold를 그대로 쓰는 탐색 평가이며 제품 성능 주장에 쓰지 않습니다. 논문 절·RQ·폴더 대응은 `../README.md`에 있습니다.

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `docs/` | `KI14_PARSER_FIX.md`(원인·수정·재파싱 비교), `MATH_REPR_PROTOCOL.md`(측정 전 고정), `MATH_REPR_RESULT.md`(결과) |
| `scripts/` | 텍스트 준비, 임베딩, 채점 |
| `results/` | 문항별 값(`math_repr_per_question.csv`)과 요약(`math_repr_summary.txt`), 본문 없음 |
| `.work/` | 로컬 전용(gitignore). 팔별 텍스트와 벡터 |

`data/`는 없습니다(입력은 `../common/data/`의 코퍼스·문항 세트).

## 구성

| 파일 | 용도 |
|---|---|
| `scripts/math_repr_prepare.py` | 팔별 고유 텍스트 목록 생성(`.work/math_repr_texts.json`) |
| `scripts/math_repr_embed.mjs` | 고유 텍스트를 batch 1로 임베딩(`.work/math_repr_vecs.json`) |
| `scripts/math_repr_score.py` | 프로토콜대로 채점하고 요약·문항별 값을 냅니다 |

## 실행

실험 폴더에서 실행합니다(`cd experiments/ki14-math-repr`).

```bash
python3 scripts/math_repr_prepare.py
node scripts/math_repr_embed.mjs
python3 scripts/math_repr_score.py
```

재파싱은 `docs/KI14_PARSER_FIX.md`의 명령으로 합니다(추출기 빌드는 `../common/scripts/vite.extractor.config.js`).

## 입력·출력

- 입력: `../common/.work/parsed`, `parsed_before`, `parsed_ki14fix`, `parsed_rendered`(논문 본문, 로컬 전용), `../common/data/corpus.json`, `questions_draft3.json`, `../rq2-citation-context/data/rq2_questions.json`.
- 저장소에 있는 결과: `results/`. 텍스트 목록 sha `0d85aaeada48`은 프로토콜 기록과 같습니다.
