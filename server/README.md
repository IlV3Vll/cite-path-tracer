# 생성 서버 (D-15)

프론트엔드가 보낸 질문과 근거 chunk로 답변을 SSE로 스트리밍하는 새 서버입니다. 계약은 `docs/02_SYSTEM_ARCHITECTURE.md` §2.9, 결정은 `docs/04_TECHNICAL_DECISIONS.md` D-13~D-15.

## 구성

| 경로 | 내용 |
|---|---|
| `app/main.py`, `app/schemas.py` | FastAPI 앱과 요청·응답 스키마(`/v1/chat`, `/v1/plan` 등) |
| `app/auth.py`, `app/store.py` | 익명 Bearer 토큰, 메모리 대화 저장 |
| `app/generator.py`, `app/prompt.py` | 답변 생성기(stub, OpenAI 호환)와 프롬프트 |
| `app/planner.py`, `app/decider.py` | 질의 계획기(생성형)와 Decisions 기반 분류(D-28, 기본 꺼짐) |
| `tests/` | `unittest` 테스트 |
| `hosting/` | 호스팅 방식 메모와 터널 스크립트(`hosting/README.md`) |

## 현재 상태

- `GENERATOR=stub`(기본)은 LLM을 호출하지 않고 받은 근거 ID만 나열합니다.
- `GENERATOR=openai`는 OpenAI 호환 API로 스트리밍합니다. 코드 기본값은 OpenAI SDK, Groq 호환 엔드포인트, 모델 `openai/gpt-oss-120b`, temperature 0, max_tokens 4096이고 환경변수가 우선합니다(D-16). 켜면 질문, 근거 문단, 참고문헌 서지정보, 이전 대화(질문·답변)가 LLM 제공자로 전달됩니다. 단위 테스트는 로컬 가짜 서버로 합니다. 실제 제공자(`gpt-6-luna`)는 연결 확인(ping)과 평가 실행으로 확인했습니다.
- 저장소는 메모리 구현입니다. 서버를 재시작하면 토큰과 대화 이력이 사라집니다(클라이언트는 토큰을 새로 발급받습니다).
- 호스팅(`hosting/`), 대화 보존·삭제 정책, 토큰 남용 방지는 미결정입니다.

## 실행

```bash
cd server
pip install -r requirements.txt
cp .env.example .env   # 값을 채운다 (.env는 커밋되지 않는다)
uvicorn app.main:app --port 8000
```

`.env`는 `server/.env` 또는 저장소 루트 `.env`를 읽고, 이미 설정된 환경변수는 덮어쓰지 않습니다. `.env` 없이 `ALLOWED_ORIGINS=... uvicorn app.main:app` 처럼 환경변수만으로도 실행됩니다(PowerShell은 `$env:ALLOWED_ORIGINS="..."`).

| 환경변수 | 의미 |
|---|---|
| `GENERATOR` | 생성기 이름. `stub`(기본) 또는 `openai` |
| `LLM_API_KEY` | `openai` 생성기의 API 키. 없으면 `GROQ_API_KEY`를 읽습니다 |
| `LLM_MODEL` | 모델 이름. 기본 `openai/gpt-oss-120b` |
| `LLM_BASE_URL` | OpenAI 호환 엔드포인트. 기본 `https://api.groq.com/openai/v1` |
| `LLM_TOKEN_PARAM` | 출력 토큰 상한 파라미터 이름. 기본 `max_tokens`, `gpt-6-luna` 같은 모델은 `max_completion_tokens` |
| `LLM_TEMPERATURE` | 비우면 기본값 0을 보냅니다. 숫자면 그 값을 모든 호출에 보냅니다(`gpt-6-luna`는 `1`). `omit`/`none`이면 보내지 않습니다 |
| `ALLOWED_ORIGINS` | CORS 허용 출처(쉼표 구분). 비우면 CORS를 켜지 않습니다 |
| `MAX_HISTORY_TURNS` | LLM 호출에 포함할 이력 턴 수의 상한. 기본 20(임시 값) |
| `MAX_HISTORY_CHARS` | 포함할 이력의 글자 예산(질문+답변 합). 기본 6000(임시 값) |

이력은 최근 턴부터 담고, 두 상한 중 먼저 걸리는 쪽에서 멈춥니다. 턴을 중간에서 자르지 않고 오래된 턴을 통째로 버립니다. 요약 압축은 하지 않습니다.

프론트엔드는 `extension/.env.local`의 `VITE_API_BASE_URL`에 서버 주소를 지정합니다.

## 테스트

```bash
cd server
python -m unittest discover -s tests -t .
```

실제 uvicorn을 임의 포트로 띄워 표준 라이브러리로 호출합니다(테스트 전용 의존성 없음).
