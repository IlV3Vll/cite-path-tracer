# Cite-Path-Tracer

논문을 읽으며 열어 본 문헌들의 흐름(**Local Reading Trail**)을 브라우저에 로컬로 저장·검색하여, **"이 문헌이 왜 인용되었는가"**를 본문 근거와 함께 설명하는 Chrome 확장 기반 RAG 연구 프로토타입입니다.

> **상태:** 개발 중인 연구용 프로토타입 (상세 현황은 [구현 현황 표](docs/05_IMPLEMENTATION_STATUS.md) 참고)

---

## 1. 문제 정의와 설계 방향

논문에서 인용된 문헌의 역할을 파악하려면 해당 문헌을 직접 찾아 읽어야 하며, 이 과정에서 읽기 흐름이 끊기고 이전 논문과의 관계를 머릿속으로 유지해야 하는 부담이 생깁니다.

**Cite-Path-Tracer**는 중앙 서버에 논문 본문 코퍼스를 수집하는 대신(약관·저작권·인프라 제약 회피), 사용자가 **자신의 접근 권한으로 직접 연 arXiv HTML 논문**을 브라우저 내부에서 파싱·임베딩·검색하는 **Local-first RAG** 방식을 실험합니다.

## 2. 동작 방식

```mermaid
flowchart LR
    A[arXiv HTML 열람] --> B[브라우저 파싱 & IndexedDB 저장]
    B --> C[브라우저 로컬 임베딩 & Dense 검색]
    C --> D[상위 chunk + 서지정보만 서버 전송]
    D --> E[FastAPI /v1/plan & SSE 답변 생성]
```

1. **로컬 수집·인덱싱:** Chrome 확장이 `arxiv.org/html/*` 페이지에서 문단·인용·참고문헌을 파싱해 IndexedDB에 저장하고, 각 chunk를 브라우저 안에서 임베딩합니다.
2. **로컬 Trail 검색:** 사용자가 사이드패널에서 질문하면 Local Reading Trail에 포함된 논문들에서 Dense 검색으로 상위 근거 chunk를 선별합니다.
3. **근거 기반 생성:** 논문 전문이 아닌 선별된 chunk와 서지정보만 서버로 보내 검색 계획(`/v1/plan`) 및 SSE 스트리밍 답변을 받습니다.

## 3. 저장소 구성

| 경로 | 역할 |
|---|---|
| [`extension/`](extension/) | Chrome 확장(Manifest V3, Svelte 5 + Vite/CRXJS, TypeScript). arXiv HTML 파싱, IndexedDB 로컬 캐시, 브라우저 내 임베딩·검색, 사이드패널 대화 UI |
| [`server/`](server/) | 생성 서버(FastAPI). 질문과 검색된 근거 chunk를 받아 검색 계획(`/v1/plan`) 수립 및 LLM 답변 SSE 스트리밍 |
| [`docs/`](docs/) | 프로젝트 개요, 제품 정의, 시스템 아키텍처, 연구·평가 계획, 기술 결정, 구현 현황 문서(`00`~`05`) |
| [`experiments/`](experiments/) | 청킹·인용 맥락·라우팅 평가 스크립트와 결과 기록(`e1-chunking/`, `e3-relation/`, `query-routing/` 등). 논문 본문 미포함 |

## 4. 구현 및 검증 현황

| 구분 | 내용 |
|---|---|
| **수동 동작 확인** | 사이드패널에서 논문 페이지 열기, 근거 번호 배지 표시, 근거 6건 포함 답변 생성 확인(논문 1편 기준) |
| **자동 테스트** | 프론트엔드 핵심 로직(검색, 근거 payload, 인용 배지 파서 등) 및 서버(API·프롬프트·계획기) 단위 테스트 구비. DOM 파서·IndexedDB·Svelte UI는 합성 데이터와 임시 하네스로 확인 |
| **최소 구현** | 근거가 인용한 문헌이 현재 Trail에 없을 때 "열어서 Trail에 추가"하도록 안내하는 카드 |
| **미구현** | 논문 간 이동 출처 기록, Trail 이력 삭제 UI 및 보존 한도 관리 |
| **미검증 영역** | 다양한 실제 arXiv 논문에서의 파싱 성공률, 다중 OS/브라우저 환경, 장기 사용 및 대규모 Trail 성능 |

## 5. 설치 및 실행

### 사전 요구 사항
* **Node.js** 22.12 이상 (개발 환경: v22)
* **Python** 3.10 이상 (개발 환경: 3.13)
* **Chrome** 브라우저

### 1) 임베딩 모델 가중치 준비
임베딩 모델은 `intfloat/multilingual-e5-small`의 ONNX 양자화(q8) 변환본인 [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small)을 사용합니다. Hugging Face 저장소에서 아래 5개 파일을 내려받아 한 디렉터리에 둔 뒤 설치 스크립트를 실행하세요. 스크립트는 모든 파일의 SHA-256 해시가 기대값과 일치할 때만 복사합니다.

* 필수 파일: `config.json`, `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json`, `onnx/model_quantized.onnx`

```bash
cd extension
npm install
npm run model:install -- <다운로드한 모델 디렉터리>
```

### 2) Chrome 확장 빌드 및 로드
서버 기본 주소(`http://127.0.0.1:8000`)는 빌드 시점에 번들에 포함되므로 **빌드 전에** `extension/.env.local`에 `VITE_API_BASE_URL`을 설정해야 합니다. 주소를 변경하면 다시 빌드해야 합니다.

```bash
cd extension
cp .env.example .env.local   # VITE_API_BASE_URL=http://127.0.0.1:8000 설정
npm run build
```

1. Chrome에서 `chrome://extensions`를 열고 **개발자 모드**를 켭니다.
2. **압축해제된 확장 프로그램을 로드**를 클릭해 `extension/dist`를 선택합니다.
3. 로드 후 표시되는 **확장 ID**를 복사해 둡니다(3단계 설정에 필요).

### 3) 생성 서버 실행

```bash
cd server
pip install -r requirements.txt
cp .env.example .env
```

`server/.env`의 `ALLOWED_ORIGINS=chrome-extension://<확장 ID>`에 2단계에서 확인한 확장 ID를 입력한 뒤 서버를 실행합니다.

```bash
uvicorn app.main:app --port 8000
```

* `GENERATOR=stub` (기본값): LLM을 호출하지 않고 검색된 근거 ID 목록만 반환합니다.
* `GENERATOR=openai`: 실제 답변 생성을 위해 OpenAI 호환 API 키와 모델명을 설정합니다. 세부 환경변수는 [`server/README.md`](server/README.md)와 [`server/.env.example`](server/.env.example)을 참고하세요. (개발 중 평가에는 `LLM_MODEL=gpt-6-luna` 사용)
* 공개 호스팅 방식은 아직 확정되지 않았습니다([`server/hosting/`](server/hosting/)).

### 4) 사용 방법
arXiv의 **HTML 버전**(`https://arxiv.org/html/<ID>`)이 제공되는 논문 페이지를 열고, 확장 아이콘으로 사이드패널을 실행해 질문합니다. 신형 arXiv ID를 지원하며 한국어 질문도 가능합니다.

## 6. 테스트 실행

```bash
# 프론트엔드 단위 테스트 및 빌드 검증
cd extension && npm test && npm run build

# 서버 단위 테스트
cd server && python -m unittest discover -s tests -t .
```

## 7. 데이터 처리 및 개인정보 범위

| 항목 | 저장·처리 위치 | 세부 동작 |
|---|---|---|
| **논문 캐시·임베딩** | 브라우저 (`IndexedDB`) | 파싱된 본문 chunk, 인용 위치, 참고문헌, 임베딩 저장. 마지막 열람 후 30일 경과 시 사이드패널 실행 시 자동 정리(현재 Trail 제외, 임시 기준). 삭제 후 재열람 시 재파싱 |
| **대화·Trail 이력** | 브라우저 (`IndexedDB`) | 사이드패널을 닫아도 유지. `New Trail` 생성 시 이전 Trail은 보존되며, 헤더 `⋮` 메뉴에서 최근 8개 조회 및 이어쓰기 가능(현재 Trail에 질문이 없을 때). 질문 없이 열람만 한 논문은 캐시에만 저장되고 첫 질문 시 Trail에 편입 |
| **설정·상태** | 브라우저 (`chrome.storage.local`) | 서버 토큰, OpenAlex API 호출 간격 관리 |
| **서버 전송 데이터** | 로컬/설정된 FastAPI 서버 | 질문, 이전 대화, **검색으로 선택된 chunk(최대 10건·8,000자)** 및 해당 chunk가 인용한 참고문헌의 서지정보(제목·저자·연도 등). **논문 전문과 URL은 전송하지 않음** |
| **서버 보관 범위** | 메모리(비영속) | 근거 chunk와 서지정보는 저장·로깅하지 않으며, 질문·답변만 메모리에 유지(재시작 시 소멸). 단, `GENERATOR=openai` 사용 시 전송 내용이 외부 LLM 제공자로 전달됨 |
| **확장 권한** | Chrome Extension | `sidePanel`, `storage`, `activeTab`, `scripting`, `https://arxiv.org/*` |

## 8. 탐색적 평가 요약

아래 결과는 모두 **소규모 탐색적 평가**(소수 문항, 단일 작성자, 단일 모델·채점자)로, 일반 성능 지표가 아닌 설계 가설 점검용 참고 자료입니다. 세부 설계와 수치, 한계는 [`experiments/`](experiments/) 내 각 결과 문서에 기록되어 있습니다.

| 연구 질문 | 실험 규모 | 핵심 관찰 및 한계 | 상세 문서 |
|---|---|---|---|
| **RQ1. 청킹 전략** | 28문항(+보강 12) | 고정 길이에 불리한 스트레스 테스트에서 구조 기반 청킹이 400자 고정 길이보다 우세(20 vs 11 / 27문항, 불일치 9:0). 길이를 맞춘 600자와는 방향은 같으나 차이 불확실(20 vs 15). 번호 목록 질문은 항목 분할로 모든 방식 실패 | [`experiments/e1-chunking/`](experiments/e1-chunking/) |
| **RQ2. 인용 맥락 결합** | 12문항 | 인용 맥락으로 검색한 대상 chunk를 포함한 답변이 미포함 대비 낫다고 보기 어려웠고 오라클과의 격차가 큼(검색 단계가 병목). 오귀속은 미관찰 | [`experiments/e3-relation/`](experiments/e3-relation/) |
| **RQ3. Trail 검색 범위** | 48문항 (층별 6~12) | 인용된 논문에 정답이 있는 질문에서 Trail 전체 검색의 이득 경향이 보였으나, 모든 비교에서 통계적 유의성은 확보되지 않음 | [`docs/03_RESEARCH_AND_EVALUATION.md`](docs/03_RESEARCH_AND_EVALUATION.md) |

## 9. 알려진 한계

* **수식 이중 추출 이슈:** 기존 파서에서는 수식을 "렌더링 글자 + LaTeX 대체 텍스트"로 이중 추출해 E3 코퍼스 5편의 chunk 519개 중 97개(18.7%)에 영향을 주었습니다. 수식을 LaTeX 단일 표현으로 추출하는 수정안(`PARSER_VERSION` 4)이 준비되어 있으며, 적용 시 기존 캐시 논문은 재열람해 갱신해야 합니다. 검색 수준에서는 두 표현 간 차이가 구분되지 않았으며([`MATH_REPR_RESULT.md`](experiments/ki14-math-repr/docs/MATH_REPR_RESULT.md)), 답변 품질 영향은 아직 측정하지 않았습니다.
* **목록형 질문 취약:** 번호·글머리 목록이 항목별 chunk로 분할되어 열거형 질문의 검색 재현율이 떨어집니다(E1).
* **지원 범위 및 외부 의존:** arXiv HTML 논문(신형 ID)만 지원하며, 일부 참고문헌 연결은 OpenAlex 제목 검색(외부 API)에 의존합니다.
* **로컬 전용 서버 구조:** 인메모리 저장소를 사용하며 토큰 발급·요청 제한(rate limit)이 없어 공개 배포에 적합하지 않습니다.
* **임베딩 실행 환경 편차:** 동일 모델이라도 Node(`onnxruntime-node`)와 브라우저 WASM 환경 간 벡터에 미세한 차이가 발생합니다. 제품은 chunk를 batch 1로 임베딩해 배치 변동성을 제거했으나, 평가 실험 대부분이 Node 하네스 기반이므로 1~2문항 차이는 실행 환경 잡음 범위 내일 수 있습니다.

## 10. 설계 문서

* [`docs/00_PROJECT_OVERVIEW.md`](docs/00_PROJECT_OVERVIEW.md) — 프로젝트 개요
* [`docs/01_PRODUCT_DEFINITION.md`](docs/01_PRODUCT_DEFINITION.md) — 제품 정의
* [`docs/02_SYSTEM_ARCHITECTURE.md`](docs/02_SYSTEM_ARCHITECTURE.md) — 시스템 아키텍처
* [`docs/03_RESEARCH_AND_EVALUATION.md`](docs/03_RESEARCH_AND_EVALUATION.md) — 연구 질문과 평가 계획
* [`docs/04_TECHNICAL_DECISIONS.md`](docs/04_TECHNICAL_DECISIONS.md) — 주요 기술 결정
* [`docs/05_IMPLEMENTATION_STATUS.md`](docs/05_IMPLEMENTATION_STATUS.md) — 구현 현황 표

## 11. 라이선스 및 고지

* **프로젝트 라이선스:** All Rights Reserved(`LICENSE`). 이 저장소의 코드와 문서는 저작권자(`IlV3Vll`)에게 모든 권리가 있으며, 별도 허락 없이 복제·수정·배포할 수 없습니다. 제3자 구성요소는 아래 고지문에 적힌 각자의 라이선스를 따릅니다.
* **제3자 고지:** [`extension/public/THIRD_PARTY_NOTICES.txt`](extension/public/THIRD_PARTY_NOTICES.txt) 참고. 임베딩 모델(`intfloat/multilingual-e5-small`)은 Hugging Face에 MIT 라이선스로 표기되어 있으며, 고지문의 저작권 표기는 이를 근거로 작성되었습니다. 고지문에는 번들에 포함되는 라이브러리(Transformers.js, onnxruntime-web, Svelte, clsx, idb 등)의 라이선스도 담겨 있습니다.
* **AI 도구 활용 고지:** 이 저장소의 코드와 문서는 AI(Claude)의 보조를 받아 작성되었습니다.
* **평가 코퍼스 미포함:** 평가에 사용한 논문 본문은 각 문헌의 라이선스 조건이 달라 저장소에 포함하지 않습니다.