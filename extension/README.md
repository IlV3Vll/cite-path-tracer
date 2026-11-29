# extension

Chrome 확장(Manifest V3, Svelte 5 + Vite/CRXJS, TypeScript)입니다. arXiv HTML 논문을 파싱해 문단·인용·참고문헌을 로컬(IndexedDB)에 저장하고, chunk를 브라우저에서 임베딩해 검색한 뒤, 선택된 근거 chunk와 서지정보만 생성 서버(`../server/`)로 보내 사이드패널에서 답변을 보여 줍니다. 제품 구조와 데이터 흐름은 `../docs/02_SYSTEM_ARCHITECTURE.md`에 있습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `manifest.json`, `sidepanel.html` | 확장 선언(권한, 사이드패널, 콘텐츠 스크립트)과 사이드패널 진입 페이지 |
| `src/background/` | 서비스 워커 |
| `src/App.svelte`, `src/main.js`, `src/app.css` | 사이드패널 UI 진입점 |
| `src/lib/chat/` | 대화 세션, 질문 전송(`chatPayload.ts`), SSE, 계획 호출(`queryPlan.ts`), 근거 인용 표시, Trail 저장 |
| `src/lib/detector/` | 페이지가 arXiv HTML 논문인지 판별 |
| `src/lib/hopper/` | arXiv HTML 파서, 참고문헌 해석(OpenAlex), 인용 연결 |
| `src/lib/retrieval/` | chunk 필터, 임베딩(Worker, `transformers.js`), 검색, 근거 구성 |
| `src/lib/store/` | 논문 캐시, 영속 키, 논문 만료 |
| `src/lib/ids/`, `src/lib/types/` | arXiv ID 정규화, 공용 타입 |
| `tests/` | 단위 테스트(`node --test`) |
| `tools/install-model.mjs` | 임베딩 모델 가중치를 SHA-256 검증 후 `public/models/`에 설치 |
| `public/` | 정적 자원. `public/models/`는 로컬에 설치하며 저장소에 없습니다 |
| `dist/` | 빌드 출력(gitignore) |

## 실행

```bash
cd extension
npm install
npm run model:install -- <받은 모델 디렉터리>   # 최초 1회. 절차는 루트 README "설치와 실행"
cp .env.example .env.local                        # VITE_API_BASE_URL에 서버 주소(예: http://127.0.0.1:8000)
npm run build                                     # 출력 dist/. chrome://extensions에서 압축해제된 확장으로 로드
npm test
```

서버 주소는 빌드할 때 확장에 포함되므로 주소를 바꾸면 다시 빌드합니다. 서버는 `ALLOWED_ORIGINS`에 `chrome-extension://<확장 ID>`를 지정해야 합니다(`../server/README.md`).

## 서버와의 계약

- 요청·응답 형식은 `../docs/02_SYSTEM_ARCHITECTURE.md` §2.9, 서버 쪽 스키마는 `../server/app/schemas.py`다.
- 전송 상한(`chatPayload.ts`의 `MAX_EVIDENCE`, `MAX_EVIDENCE_TEXT`, `MAX_QUESTION`, `MAX_REFERENCE_IDS`, `MAX_AUTHORS`, `queryPlan.ts`의 `MAX_PLAN_QUERIES`, `MAX_QUERY_CHARS`)은 서버의 같은 이름 상수와 손으로 맞춘 값입니다. 한쪽을 바꾸면 다른 쪽도 바꿉니다.
- 서버로 보내는 필드, manifest 권한(`permissions`, `host_permissions`)을 바꾸는 변경은 승인 대상입니다(`../CLAUDE.md`).
