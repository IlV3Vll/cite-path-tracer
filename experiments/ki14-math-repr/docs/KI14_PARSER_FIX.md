# KI-14 파서 수식 이중 추출 수정과 재파싱 비교 (2026-11-22, wip, LLM 호출 없음)

## 원인 (확인)

arXiv HTML(LaTeXML)의 수식은 `<math alttext="x"><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>` 꼴이다. 파서의 `getText`는 `textContent`를 쓰므로 렌더링 글자(MathML)와 LaTeX 주석(annotation)이 모두 이어 붙는다(예: `17.9% →\rightarrow 58.1%`, `𝐱\mathbf{x}`). 저장된 E3 코퍼스 HTML에서 `<math>`는 CoT 한 편에만 242개다(같은 수의 `alttext`·`annotation`).

## 수정

- `arxivParser.ts`: `plainText(el)`이 `<math>`를 alttext(LaTeX) 한 번만 남긴 텍스트를 만든다. alttext가 없으면 LaTeX 주석, 그것도 없으면 렌더링 글자. `getText`(chunk·표·제목·앵커)와 `getContextSentence`(인용 문장)가 이를 쓴다. 인용 문장은 문장 경계를 링크 위치로 잡으므로, 복제본에 표지를 넣고 수식을 바꾼 뒤 위치를 잰다.
- `pageLocator.ts`: 페이지의 문단 앞부분 비교에 같은 규칙(`pageText`)을 쓴다. 쓰지 않으면 수식이 앞 40자 안에 든 chunk가 `id` 없는 섹션에서 위치를 못 찾는다. 두 구현의 대체 규칙이 같은지는 `tests/pageLocator.test.ts`가 소스 비교로 확인한다(주입 격리 때문에 코드를 공유할 수 없다).
- `PARSER_VERSION` 3 → 4. 이미 저장한 논문은 다시 열어 재파싱해야 갱신된다(기존과 같은 방식).
- LaTeX(alttext)를 고른 이유: LLM이 읽기에 모호하지 않고(`𝐱′` 대 `\mathbf{x}^{\prime}`) 구조(분수·첨자)가 남는다. 단점은 검색 임베딩에 LaTeX 토큰이 섞이는 것이다. 렌더링 글자만 남기는 대안은 자연어에 가깝지만 분수·첨자 구조를 잃는다. **둘 중 어느 쪽이 낫다는 측정은 이 문서 작성 후 검색 수준에서만 했다: 구분되지 않았다(`MATH_REPR_RESULT.md`). 답변(LLM이 읽는 쪽)은 측정하지 않았다.**

## 재파싱 비교 (같은 저장 HTML 8편, 수정 전·후 추출기, 제품 파서를 헤드리스 Chrome에서 실행)

chunk 수·chunkId·referenceIds·인용 수·`refKey`·`chunkId`·섹션은 전부 같다(코어 5편과 방해 3편 모두 단언으로 확인). 바뀐 것은 텍스트뿐이다.

| 논문 | chunk | 텍스트가 바뀐 chunk | 인용 문장이 바뀐 인용 |
|---|---|---|---|
| CoT | 166 | 17 (10.2%) | 4 / 151 |
| ZSR | 121 | 17 (14.0%) | 1 / 141 |
| SC | 80 | 17 (21.2%) | 36 / 134 |
| Demo | 70 | 24 (34.3%) | 2 / 110 |
| STaR | 82 | 22 (26.8%) | 5 / 88 |
| (코어 5편 합계) | 519 | **97 (18.7%)** | 48 / 624 |
| AutoCoT | 77 | 25 (32.5%) | 9 / 110 |
| L2M | 316 | 8 (2.5%) | 4 / 55 |
| Cplx | 50 | 8 (16.0%) | 4 / 100 |

- 이전에 E1 문서와 README에 적은 "519개 중 170개(32.8%)"는 LaTeX 조각·숫자 반복을 찾는 휴리스틱이라 과대였다. 실제로 이 수정이 바꾸는 chunk는 97개(18.7%)다.
- 글자 수는 논문별로 0.1–1.3% 줄어든다. `.work/parsed`(E1·E3 코퍼스)는 수정 전 추출기 결과와 5편 모두 같음을 확인했다.
- SC의 인용 문장이 134개 중 36개나 바뀐 것은 이 논문의 인용 문장에 수식이 많기 때문이다. RQ2의 C 질의(인용 맥락)가 이 문장을 쓰므로, 수정 파서로 만든 코퍼스에서는 C의 검색 질의가 달라진다.

## 확인한 것과 하지 않은 것

- 확인: 실제 arXiv HTML 8편을 제품 파서로 파싱해 오류 0, 구조 동일, 수식 텍스트가 한 번만 남는 것을 사례로 확인(`17.9% \rightarrow 58.1%`). 프론트엔드 `npm test` 149건·`npm run build` 통과.
- 하지 않음: 파서(DOM)의 단위 테스트(jsdom이 저장소 의존성이 아니라 새 의존성 승인이 필요하다. 검증은 위 실제 HTML 실행으로 했다), 수정 파서가 검색 recall·답변에 주는 영향(E1·E3·RQ2를 다시 돌리지 않았다), 실제 사이드패널에서의 확인, `pageLocator`의 DOM 동작 실행(주입 함수라 하네스에서 따로 실행하지 않았다).
- E1·E3·RQ2의 수치는 모두 수정 전 파서의 텍스트로 얻은 것이다. 수정 파서로 코퍼스를 다시 만들면 Gold span·키 span이 달라질 수 있어 결과를 섞어 비교하지 않는다.

## 재현

```
cd frontend && npx vite build -c ../experiments/e3-relation/scripts/vite.extractor.config.js
PUPPETEER_DIR=<puppeteer-core 위치> node experiments/e3-relation/scripts/parse_html.mjs <HTML 폴더> experiments/e3-relation/.work/parsed_ki14fix
```
저장 HTML은 저장소에 없다(논문별 라이선스). 수정 전 추출기는 수정 전 커밋(f6a9fa5 이전)에서 같은 명령으로 빌드한다.
