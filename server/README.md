# 생성 서버 (D-15)

프론트엔드가 보낸 질문과 근거 chunk로 답변을 SSE로 스트리밍하는 새 서버다. 계약은 `docs/02_SYSTEM_ARCHITECTURE.md` §2.9, 결정은 `docs/04_TECHNICAL_DECISIONS.md` D-13~D-15.

## 현재 상태

- LLM 제공자 어댑터는 없다. `GENERATOR=stub`(기본)은 LLM을 호출하지 않고 받은 근거 ID만 나열한다. 제공자, 비용, 외부 서비스 접속은 승인 전이다.
- 저장소는 메모리 구현이다. 서버를 재시작하면 토큰과 대화 이력이 사라진다(클라이언트는 토큰을 새로 발급받는다).
- 호스팅, 대화 보존·삭제 정책, 토큰 남용 방지는 미결정이다.

## 실행

```bash
cd server
pip install -r requirements.txt
ALLOWED_ORIGINS=chrome-extension://<확장 ID> uvicorn app.main:app --port 8000
```

| 환경변수 | 의미 |
|---|---|
| `GENERATOR` | 생성기 이름. 기본 `stub` |
| `ALLOWED_ORIGINS` | CORS 허용 출처(쉼표 구분). 비우면 CORS를 켜지 않는다 |
| `MAX_HISTORY_TURNS` | LLM 호출에 포함할 최근 턴 수. 기본 4(임시 값) |

프론트엔드는 `frontend/.env.local`의 `VITE_API_BASE_URL`에 서버 주소를 지정한다.

## 테스트

```bash
cd server
python -m unittest discover -s tests -t .
```

실제 uvicorn을 임의 포트로 띄워 표준 라이브러리로 호출한다(테스트 전용 의존성 없음).
