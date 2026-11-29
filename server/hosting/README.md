# 호스팅 (교체 가능하게 분리, PROPOSED)

서버는 호스팅 방식을 모릅니다. 프로세스는 `uvicorn app.main:app` 하나이고, 설정은 모두 환경변수입니다. 호스팅은 이 프로세스를 어떻게 외부에서 닿게 하느냐의 문제라서 이 디렉터리에 따로 둡니다. 확정된 결정이 아닙니다(04 §10 미해결 목록).

| 방식 | 상태 | 비고 |
|---|---|---|
| 로컬 서버 직접 연결 | `127.0.0.1:8000`에서 실행하고 `VITE_API_BASE_URL`을 그 주소로 둡니다 | 같은 컴퓨터의 확장에서만 닿습니다 |
| 로컬 서버 + cloudflared 터널 | `cloudflared-tunnel.sh` | 내 컴퓨터가 켜져 있어야 합니다. 아래 제약 참고 |
| 상시 호스팅(VPS, PaaS, 컨테이너) | 미정 | 서버 코드 변경 없이 같은 환경변수로 실행. 비용·외부 서비스 도입이므로 승인 필요 |

## 어떤 방식이든 필요한 것

- `ALLOWED_ORIGINS=chrome-extension://<확장 ID>`: CORS 허용 출처. 서버를 외부에 열 때는 반드시 지정합니다.
- `GENERATOR=openai`, `LLM_API_KEY`(또는 `GROQ_API_KEY`), 선택으로 `LLM_MODEL`, `LLM_BASE_URL`.
- 프론트엔드는 `extension/.env.local`의 `VITE_API_BASE_URL`에 공개 주소를 넣고 다시 빌드합니다. 확장 manifest는 바꾸지 않습니다(CORS만으로 동작).

## cloudflared 터널의 제약

- Cloudflare 공식 문서는 quick tunnel이 Server-Sent Events(SSE)를 지원하지 않는다고 적습니다. 이 서버는 답변을 SSE로 스트리밍하므로 quick tunnel 경유 시 스트리밍이 동작하지 않을 수 있습니다. 이 저장소에서는 quick tunnel 경유 스트리밍을 직접 시험하지 않았습니다. named tunnel은 SSE를 지원한다고 문서에 있으나 이 역시 시험하지 않았습니다.
- `cloudflared tunnel --url ...`(quick tunnel)은 실행할 때마다 주소가 바뀝니다. 주소가 바뀌면 `VITE_API_BASE_URL`을 갱신하고 확장을 다시 빌드해야 합니다. 고정 주소가 필요하면 Cloudflare 계정의 named tunnel이 필요한데, 외부 서비스 설정이므로 승인 사항입니다.
- 서버 저장소가 메모리라 프로세스를 재시작하면 토큰과 대화 이력이 사라집니다.
- 인증은 익명 Bearer 토큰뿐이고 발급 제한이 없습니다. 주소가 공개되면 누구나 토큰을 받아 LLM 호출 비용을 쓸 수 있습니다.
