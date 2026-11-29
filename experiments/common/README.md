# common

여러 실험 폴더가 함께 쓰는 도구와 데이터입니다. 실험이 아니므로 연구 질문, 프로토콜, 결과 문서는 없습니다. 사용하는 실험은 `e3-relation/`, `rq2-citation-context/`, `ki35-attribution/`, `ki14-math-repr/`이며, 각 실험이 이 폴더의 스크립트를 `../common/scripts/…`로 부릅니다. 폴더 규약은 `../README.md` §0과 같습니다.

## 폴더 구성

| 폴더 | 내용 | 저장소 |
|---|---|---|
| `scripts/` | 답변 생성·채점 모듈, 파서, 브라우저 하네스, vite 설정, 단위 테스트 | 있음 |
| `data/` | 코퍼스 식별자, 문항·Gold, 필수 요점 | 있음 |
| `.work/` | 파싱 결과(논문 본문), 추출기·브라우저 하네스 빌드 | 없음(gitignore) |

## 구성

| 파일 | 용도 | 비고 |
|---|---|---|
| `data/corpus.json` | 코어 5편 + 방해 3편의 arXiv ID·제목 접두·역할 | 사용자가 제공한 HTML 8편 기준 |
| `data/questions_draft3.json` | 질문 48개(S1–S5), Gold chunk, 대체 Gold 칸, 검토 기록 | 사용자 검토 반영본 |
| `data/required_points_draft.json` | 문항별 필수 요점 초안(48문항) | 사용자 검토 반영 |
| `scripts/vite.extractor.config.js` | 제품 파서(`arxivDocumentExtractor.iife.ts`)를 단일 스크립트로 묶습니다 | `cd extension && npx vite build -c ../experiments/common/scripts/vite.extractor.config.js` |
| `scripts/parse_html.mjs` | 저장된 arXiv HTML을 제품 파서로 파싱해 `.work/parsed/`에 씁니다 | puppeteer-core는 저장소 밖에 설치 |
| `scripts/bench_browser/` | 브라우저(WASM)에서 제품 임베더·`searchTrail`을 실행하는 페이지와 vite 설정 | 빌드 출력 `.work/bench_dist`. `e3-relation/scripts/bench_browser.mjs`, `product_browser.mjs`, `rq2-citation-context/scripts/rq2_c_retrieval.mjs`가 사용 |
| `scripts/answer_run.py` | 생성 입력을 서버 어댑터로 생성합니다(재개·재시도, `finish_reason`·토큰 기록). 사용자 실행 | `ANSWER_WORK`로 작업 폴더 지정 |
| `scripts/answer_smoke.py` | 소량 호출로 `finish_reason`·인용 형식을 확인합니다. 사용자 실행 | |
| `scripts/answer_score.py` | D1–D3·F 결정적 채점과 층별 쌍체 보고 | |
| `scripts/answer_judge.py` | Gemini 채점 묶음, 붙여넣은 JSON 파서, 사용자 표본, 보고 | |
| `scripts/prompt_variants.py` | KI-35 프롬프트 변형(`p0`, `v1`). 측정 전용이며 제품 프롬프트는 바꾸지 않습니다 | |
| `scripts/test_answer_*.py` | 위 모듈의 단위 테스트(가짜 제공자, 합성 답변) | |

## 실행

```bash
cd experiments/common/scripts && python3 -m unittest discover -p "test_*.py"
```

`answer_*.py`는 작업 폴더를 `ANSWER_WORK`로 받습니다(`experiments/` 기준 상대 경로 또는 절대 경로, 기본 `e3-relation/.work`). 실험 폴더에서 `python3 ../common/scripts/answer_run.py …`로 실행하며, 실험별 명령은 각 실험의 프로토콜에 있습니다.
`test_answer_run.py`는 `ANSWER_WORK`의 `answer_inputs.json`(본문 포함, 로컬 전용)이 있어야 하고 실제 제공자 없이 로컬 가짜 서버로 확인합니다.

## 입력·출력

- 논문 본문과 파싱 결과는 저장소에 없습니다(논문별 라이선스). `.work/`는 gitignore됩니다.
- 파일 위치 전체는 `../README.md` §2.
