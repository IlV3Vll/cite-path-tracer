"""새 생성 서버 (결정 D-15). 계약은 docs/02 §2.9.

실행: `cd server && uvicorn app.main:app --port 8000`
환경변수
- GENERATOR: 생성기 이름. 기본 `stub`(LLM 미연결).
- ALLOWED_ORIGINS: CORS 허용 출처(쉼표 구분, 예: `chrome-extension://<확장 ID>`). 비우면 CORS를 켜지 않는다.
- MAX_HISTORY_TURNS: LLM 호출에 포함할 최근 턴 수의 상한. 기본 20(임시 값, 정책 미정).
- MAX_HISTORY_CHARS: 포함할 이력의 글자 예산(질문+답변 합). 기본 6000(임시 값, 정책 미정). 먼저 걸리는 쪽이 적용된다.

설정은 환경변수가 우선하고, `.env` 파일(`server/.env` 또는 저장소 루트 `.env`)이 있으면 비어 있는 값만 채운다(D-19).
`server/.env.example`을 복사해서 쓴다.

로그에는 질문, 근거 본문, 참고문헌 메타데이터를 남기지 않는다(D-14). 개수와 길이만 남긴다.
"""
from __future__ import annotations

import json
import logging
import os
from collections.abc import AsyncIterator

from dotenv import find_dotenv, load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from .auth import TokenStore
from .generator import Generator, make_generator
from .prompt import build_generation_input
from .schemas import ChatRequest
from .store import ConversationStore, Turn

logger = logging.getLogger("citetrail.server")

DEFAULT_MAX_HISTORY_TURNS = 20
DEFAULT_MAX_HISTORY_CHARS = 6000


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def create_app(
    generator: Generator | None = None,
    token_store: TokenStore | None = None,
    conversation_store: ConversationStore | None = None,
    allowed_origins: list[str] | None = None,
    max_history_turns: int = DEFAULT_MAX_HISTORY_TURNS,
    max_history_chars: int = DEFAULT_MAX_HISTORY_CHARS,
) -> FastAPI:
    app = FastAPI(title="Cite-Path-Tracer generation server")
    tokens = token_store or TokenStore()
    conversations = conversation_store or ConversationStore()
    gen = generator or make_generator(os.environ.get("GENERATOR", "stub"))

    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=allowed_origins,
            allow_methods=["POST", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type"],
        )

    def current_user(authorization: str | None = Header(default=None)) -> str:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise HTTPException(status_code=401, detail="Bearer 토큰이 필요합니다.")
        user_key = tokens.verify(token.strip())
        if user_key is None:
            raise HTTPException(status_code=401, detail="유효하지 않은 토큰입니다.")
        return user_key

    @app.post("/v1/session")
    def create_session() -> dict:
        return {"token": tokens.issue()}

    @app.post("/v1/chat")
    async def chat(request: ChatRequest, user_key: str = Depends(current_user)):
        history = conversations.history(
            user_key, request.conversationId, max_history_turns, max_history_chars
        )
        generation = build_generation_input(request, history)
        logger.info(
            "chat conversation=%s evidence=%d references=%d question_chars=%d history_turns=%d generator=%s",
            request.conversationId,
            len(request.evidence),
            len(request.references),
            len(request.question),
            len(history),
            gen.name,
        )

        async def events() -> AsyncIterator[str]:
            parts: list[str] = []
            try:
                async for piece in gen.stream(generation):
                    parts.append(piece)
                    yield _sse({"chunk": piece})
            except Exception as exc:  # 본문이 섞일 수 있어 예외 메시지는 로그에 남기지 않는다.
                logger.error("generation failed: %s", type(exc).__name__)
                yield _sse({"error": "답변을 생성하는 중 오류가 발생했습니다."})
                return
            answer = "".join(parts)
            if answer.strip():
                conversations.append(
                    user_key, request.conversationId, Turn(request.question, answer)
                )
            yield _sse({"done": True})

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return app


def load_env_file(path: str | None = None) -> str | None:
    """`.env`를 읽어 환경변수를 채운다. 이미 설정된 환경변수는 덮어쓰지 않는다(호스팅 환경의 값이 우선).

    path가 없으면 이 파일 위치에서 위로 올라가며 찾는다(server/.env, 저장소 루트 .env). 찾은 경로를 돌려준다.
    """
    found = path or find_dotenv()
    if not found:
        return None
    load_dotenv(found, override=False)
    return found


def _app_from_env() -> FastAPI:
    load_env_file()
    origins = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
    turns = int(os.environ.get("MAX_HISTORY_TURNS", DEFAULT_MAX_HISTORY_TURNS))
    chars = int(os.environ.get("MAX_HISTORY_CHARS", DEFAULT_MAX_HISTORY_CHARS))
    return create_app(allowed_origins=origins or None, max_history_turns=turns, max_history_chars=chars)


app = _app_from_env()
