#!/usr/bin/env bash
# 원래 호스팅 방식(기존 backend/server.py docstring): 로컬 서버를 cloudflared 터널로 노출한다.
# 서버 코드는 이 방식에 의존하지 않는다. 다른 호스팅으로 바꿀 때는 이 파일을 쓰지 않으면 된다(server/hosting/README.md).
set -euo pipefail

PORT="${PORT:-8000}"
cd "$(dirname "$0")/.."

# 확장 ID는 chrome://extensions에서 확인한다. 쉼표로 여러 개를 줄 수 있다.
: "${ALLOWED_ORIGINS:?ALLOWED_ORIGINS=chrome-extension://<확장 ID> 를 지정하세요}"
export ALLOWED_ORIGINS

uvicorn app.main:app --host 127.0.0.1 --port "$PORT" &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT

# 출력에 나온 https://*.trycloudflare.com 주소를 extension/.env.local의 VITE_API_BASE_URL에 넣고 다시 빌드한다.
cloudflared tunnel --url "http://localhost:$PORT"
