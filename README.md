# Cite-Path-Tracer

논문을 읽으면서 열어 본 논문들(**Local Reading Trail**)을 함께 저장·검색하여 "이 문헌이 왜 인용되었는가"를 근거와 함께 설명하는 Chrome 확장 기반 RAG 보조 도구다.

> 상태: 개발 중인 연구용 프로토타입이다.

## 문제 정의

논문에서 인용된 문헌의 역할을 이해하려면 그 문헌을 직접 찾아봐야 한다. 이로 인해 읽기 흐름이 끊기거나 이전 논문과의 관계를 기억해야 했다.

이 프로젝트는 사용자가 **자신의 접근 권한으로 연 arXiv 논문**을 브라우저에서 파싱·저장하여 인용 문맥과 인용된 논문의 본문 근거를 검색하는 데 활용하는 방식을 실험한다. 중앙 서버에 본문 코퍼스를 수집하는 방식은 약관·저작권·인프라 부담 때문에 택하지 않았다.

## 구성

| 경로 | 내용 |
|---|---|
| `extension/` | Chrome 확장(Manifest V3, Svelte 5 + Vite/CRXJS, TypeScript). arXiv HTML 파싱, 로컬 캐시(IndexedDB), 브라우저 안 임베딩·검색, 사이드패널 대화 UI |
| `server/` | 생성 서버(FastAPI). 질문과 검색된 근거 chunk를 받아 LLM 답변을 SSE로 스트리밍. 검색 계획 단계(`/v1/plan`) 포함 |
| `docs/` | 프로젝트 개요·제품 정의·구조·연구/평가 계획·기술 결정(`00`~`04`) |
| `experiments/` | 평가 스크립트와 결과 기록(`e1-chunking/`, `e3-relation/`, `rq2-citation-context/`, `ki35-attribution/`, `ki14-math-repr/`, `query-routing/`, 공용 도구·데이터 `common/`; 색인은 `experiments/README.md`). 논문 본문은 포함하지 않는다 |

**README 기준.** README는 아래 폴더에만 둔다. 한 가지 종류의 파일만 담는 폴더(`docs/`, `scripts/`, `data/`, `results/`, `tests/`, `src/` 등)에는 두지 않고, 상위 README의 폴더 표가 설명한다(`results/`는 `MANIFEST.md`가 생성 스크립트와 입력 sha를 적는다).

| README가 있는 곳 | 기준 |
|---|---|
| 저장소 루트 | 프로젝트 입구 |
| `extension/`, `server/` | 따로 설치·빌드·실행하는 최상위 단위 |
| `server/hosting/` | 본 코드와 별개의 배포 절차가 있는 하위 폴더 |
| `experiments/`와 그 아래 모든 폴더(`common/` 포함) | `experiments/README.md`가 색인, 각 폴더가 입구(폴더 규약 §0) |

README는 폴더가 무엇인지, 어디서 어떻게 실행하는지, 입력과 출력이 어디에 있는지를 적는다. 수치와 해석은 결과 문서에 두고 README에 옮기지 않는다.

동작 개요: 확장이 arXiv HTML(`arxiv.org/html/…`) 논문을 파싱해 문단·인용·참고문헌을 로컬에 저장하고, chunk를 브라우저에서 임베딩한다. 사용자가 질문하면 Trail에 있는 논문들에서 Dense 검색으로 상위 chunk를 고르고, 그 chunk와 서지정보만 서버로 보내 답변을 받는다.

## 현재 상태

상세와 근거는 `docs/05_IMPLEMENTATION_STATUS.md`(구현 현황 표)와 PR 본문에 있다.

- **사이드패널에서 수동으로 확인한 동작:** 논문 페이지 열기, 근거 번호 배지, 근거 6건을 포함한 답변 표시(병합 빌드, 논문 1편).
- **자동 테스트가 있음:** 프론트엔드 로직(검색, 근거 payload, 인용 배지 파서 등)과 서버(API·프롬프트·계획기). 파서(DOM), IndexedDB, Svelte UI는 자동 테스트가 거의 없고 합성 데이터와 임시 하네스로만 확인했다.
- **미구현:** 논문 간 이동 출처 기록, Trail 이력의 자동 삭제와 보존 한도(D-6 잔여).
- **최소 구현:** 근거가 인용한 문헌이 Trail에 없으면 "열어서 Trail에 추가"하도록 안내하는 카드(D-7).
- **검증하지 못한 것:** 다양한 실제 arXiv 논문에서의 파싱 성공률, 여러 PC·브라우저 환경, 장기 사용, 대규모 Trail.

## 설치와 실행

시스템 요구 사항:
- Node.js 22.12 이상 (개발 환경 v22)
- Python 3.10 이상 (개발 환경 3.13)
- Chrome

### 1) 임베딩 모델 가중치 준비

모델은 `Xenova/multilingual-e5-small`(`intfloat/multilingual-e5-small`의 ONNX 변환본, q8)으로 https://huggingface.co/Xenova/multilingual-e5-small에서 확인할 수 있다. Hugging Face에 등록된 파일에서 `config.json`, `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json`, `onnx/model_quantized.onnx`를 한 경로에 두고 설치 스크립트로 복사한다. 스크립트는 SHA-256이 기대값과 모두 일치할 때만 복사한다.

```bash
cd extension
npm install
npm run model:install -- <받은 모델 디렉터리>
```

### 2) 확장 빌드와 로드

서버는 3단계에서 `--port 8000`으로 실행하므로 서버 주소는 `http://127.0.0.1:8000`이다. 이 주소는 빌드할 때 확장에 포함되므로 **빌드 전에** `extension/.env.local`의 `VITE_API_BASE_URL`에 작성한다. 주소를 바꾸면 다시 빌드한다.

```bash
cd extension
cp .env.example .env.local   # VITE_API_BASE_URL=http://127.0.0.1:8000 으로 작성
npm run build
```

Chrome `chrome://extensions`에서 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드**로 `extension/dist`를 선택한다. 로드 후 표시되는 **확장 ID**를 확인해 둔다(3단계에서 사용한다).

### 3) 서버 실행

```bash
cd server
pip install -r requirements.txt
cp .env.example .env
```

`server/.env`에서 `ALLOWED_ORIGINS=chrome-extension://<확장 ID>`에 2단계에서 확인한 확장 ID를 넣은 뒤 서버를 실행한다.

```bash
uvicorn app.main:app --port 8000
```

`GENERATOR=stub`(기본)은 LLM을 호출하지 않고 근거 ID만 나열한다.

실제 답변은 `GENERATOR=openai`로 설정을 바꾸고 OpenAI 호환 API 키를 넣어야 한다. 환경변수는 `server/README.md`와 `server/.env.example`에 있다. 개발 중 평가에는 `LLM_MODEL=gpt-6-luna`를 사용했다.

> 제품 호스팅 방식은 확정되지 않았다(`server/hosting/`).

### 사용

arXiv의 **HTML 버전**(`https://arxiv.org/html/<ID>`)이 있는 논문을 열고 확장 아이콘으로 사이드패널을 연 뒤 질문한다.

신형 arXiv ID만 지원하며 한국어 질문도 가능하다.

## 테스트

```bash
cd extension && npm test && npm run build
cd server && python -m unittest discover -s tests -t .
```

## 데이터와 개인정보

- 논문 HTML 파싱, 문단·임베딩 저장, 검색은 브라우저에서 한다. 로컬에는 IndexedDB(논문 캐시, 임베딩, 대화와 Trail 이력)와 `chrome.storage.local`(서버 토큰, OpenAlex 호출 쉬는 시간 등)을 쓴다.
- 대화와 Trail(확정된 논문 목록)은 이 기기의 IndexedDB에 저장되어 사이드패널을 닫았다 열어도 이어진다. "New Trail"을 눌러도 이전 Trail은 지우지 않고 남긴다. 헤더의 more_vert(⋮) 메뉴에서 이전 Trail 8개를 보고 하나를 골라 이어서 쓸 수 있다(지금 Trail은 이력에 남는다). 메뉴 아래의 "설정"에서 기록을 기간별(전체, 지난 1시간, 지난 24시간, 지난 7일)로 지울 수 있다. 지우는 것은 이 기기의 Trail 기록뿐이며 저장된 논문·임베딩과 서버에 이미 전송된 대화는 지우지 않는다. 오래된 Trail의 자동 삭제는 아직 없다.
- 로컬에 저장한 논문(본문 chunk·인용 위치·참고문헌)과 임베딩은 마지막으로 연 지 30일이 지나면 사이드패널을 열 때 지운다(현재 Trail의 논문은 제외, 임시 값). 지운 논문은 다시 열면 새로 파싱한다. 질문 없이 열어 보기만 한 논문은 캐시에는 저장되지만 Trail(검색 범위)에는 첫 질문을 보낸 뒤에 들어간다.
- 서버 전송 범위: 질문, 이전 대화, **검색으로 고른 chunk**(최대 10건·8,000자)와 그 chunk가 인용한 참고문헌의 서지정보(제목·저자·연도 등). 논문 전체나 URL은 보내지 않는다.
- 서버는 근거 chunk와 서지정보를 저장·로깅하지 않고, 질문과 답변만 메모리에 저장한다(재시작하면 사라진다). 다만 `GENERATOR=openai`이면 위 내용이 **LLM 제공자로 전달된다**.
- 확장 권한은 `sidePanel`, `storage`, `activeTab`, `scripting`과 `https://arxiv.org/*` 접근이다.

## 평가 요약

모두 작은 규모의 탐색적 평가다. 문항은 소수이고 작성자가 같으며 모델·채점자가 한 종류라 일반 성능으로 읽으면 안 된다. 수치와 한계는 `experiments/*/`의 결과 문서에 있고, 논문 절·RQ·실험 번호·폴더·결과 파일의 대응과 출력 위치는 `experiments/README.md`에 있다.

- **RQ1 청킹(E1, `experiments/e1-chunking/`):** 고정 길이에 불리하도록 정한 스트레스 테스트를 진행했다. 28문항(+보강 12)에서, 구조 기반 청킹이 400자 고정 길이보다 앞섰고(20 대 11/27문항, 불일치 9:0) 길이를 맞춘 600자와는 방향은 같지만 차이가 불확실했다(20 대 15). 번호 목록 질문은 구조 기반 청킹이 항목을 쪼개 모든 방식이 실패했다.
- **RQ2 인용 맥락 결합(`experiments/rq2-citation-context/`):** 12문항. 인용 맥락으로 검색한 인용 대상 chunk를 넣은 답변은 넣지 않은 답변보다 낫다고 하기 어려웠고 오라클과의 차이가 컸다(검색이 병목). 오귀속은 관찰되지 않았다.
- **RQ3 Trail 검색 범위(`experiments/e3-relation/docs/RQ3_RESULT.md`):** 48문항, 층별 6–12문항. 인용된 논문에 정답이 있는 질문에서 Trail 전체 검색의 이득이 보였고 어떤 비교도 통계적으로 유의하지 않았다.

## 알려진 한계

- 파서가 수식을 "렌더링 글자 + LaTeX 대체 텍스트"로 이중 추출하던 문제(KI-14)의 수정안이 있다(`PARSER_VERSION` 4, 수식을 LaTeX 한 번만 넣음, 병합 전). 수정 전 파서에서는 E3 코퍼스 5편의 chunk 519개 중 97개(18.7%)의 텍스트가 이 문제로 달라졌다. 이미 저장한 논문은 다시 열어야 새 파서로 갱신된다. 수식 표현(LaTeX 대 렌더링 글자)을 검색 수준에서 비교했을 때 구분되지 않았고(`experiments/ki14-math-repr/docs/MATH_REPR_RESULT.md`) 답변에 주는 영향은 측정하지 않았다.
- 번호·글머리 목록은 항목별 chunk로 쪼개져 열거형 질문에서 검색되기 어렵다(E1).
- arXiv HTML 논문만 지원한다. 참고문헌 연결 일부는 OpenAlex 제목 검색(외부 호출)에 의존한다.
- 서버 저장소는 메모리이고 토큰 발급·요청 제한이 없다. 공개 호스팅은 하지 않았다(KI-18).
- 임베딩 벡터는 같은 모델이라도 실행 환경(onnxruntime-node 대 브라우저 WASM)에 따라 미세하게 다르다(KI-27). 제품은 chunk를 batch 1로 임베딩해 배치 구성에 따른 변동은 없앴다. 평가 실험은 대부분 Node 하네스로 돌렸으므로 문항 1–2개 차이는 이 잡음 안에 있을 수 있다.

## 문서

`docs/00_PROJECT_OVERVIEW.md`(개요), `01_PRODUCT_DEFINITION.md`(제품), `02_SYSTEM_ARCHITECTURE.md`(구조), `03_RESEARCH_AND_EVALUATION.md`(연구 질문과 평가), `04_TECHNICAL_DECISIONS.md`(기술 결정), `05_IMPLEMENTATION_STATUS.md`(구현 현황 표). 실험은 `experiments/README.md`가 색인이다. 개발 지침은 `CLAUDE.md`다.

## 라이선스와 고지

- 프로젝트 라이선스: MIT(`LICENSE`). 이 라이선스는 이 저장소의 코드와 문서에 적용되며, 제3자 구성요소(임베딩 모델 가중치, 라이브러리)는 아래 고지문의 조건을 따른다. 논문 본문과 평가 데이터에는 적용되지 않는다.
- 제3자 고지: `extension/public/THIRD_PARTY_NOTICES.txt`. 임베딩 모델(`intfloat/multilingual-e5-small`)은 Hugging Face에 MIT로 표시되어 있고, 고지문의 저작권 줄은 그 표시를 근거로 한 표기다.
- 이 저장소의 코드와 문서 일부는 AI(Claude)의 도움으로 작성되었다.
- 평가에 쓴 논문 본문은 저장소에 포함하지 않는다(논문별 라이선스가 다르다).
