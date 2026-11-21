"""새 생성 서버 (결정 D-15). 계약은 docs/02 §2.9.

실행: `cd server && uvicorn app.main:app --port 8000`
환경변수
- GENERATOR: 생성기 이름. 기본 `stub`(LLM 미연결).
- ALLOWED_ORIGINS: CORS 허용 출처(쉼표 구분, 예: `chrome-extension://<확장 ID>`). 비우면 CORS를 켜지 않는다.
- MAX_HISTORY_TURNS: LLM 호출에 포함할 최근 턴 수의 상한. 기본 20(임시 값, 정책 미정).
- MAX_HISTORY_CHARS: 포함할 이력의 글자 예산(질문+답변 합). 기본 6000(임시 값, 정책 미정). 먼저 걸리는 쪽이 적용된다.
- PLANNER_MODE: `generative`(기본) 또는 `decisions`(PROPOSED, Decisions API로 분류하고 필요할 때만 생성형 계획기를 부른다).
- PLAN_TIMEOUT_SECONDS: `/v1/plan`의 계획 생성 제한 시간. 기본 8(임시 값). 클라이언트 제한 시간(10초)이 이 값보다 1.5초 이상 길어야 서버의 오류 이벤트가 먼저 도착한다.

설정은 환경변수가 우선하고, `.env` 파일(`server/.env` 또는 저장소 루트 `.env`)이 있으면 비어 있는 값만 채운다(D-19).
`server/.env.example`을 복사해서 쓴다.

로그에는 질문, 근거 본문, 참고문헌 메타데이터를 남기지 않는다(D-14). 개수와 길이만 남긴다.
"""
from __future__ import annotations

import asyncio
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
from .planner import Planner, make_planner
from .prompt import build_direct_input, build_generation_input
from .schemas import ChatRequest, PlanRequest
from .store import ConversationStore, Turn

logger = logging.getLogger("citetrail.server")

DEFAULT_MAX_HISTORY_TURNS = 20
DEFAULT_MAX_HISTORY_CHARS = 6000
DEFAULT_PLAN_TIMEOUT_SECONDS = 8.0  # 임시 값(3.5에서 완화). 계획이 늦으면 클라이언트가 기존 검색으로 대체한다.


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def create_app(
    generator: Generator | None = None,
    token_store: TokenStore | None = None,
    conversation_store: ConversationStore | None = None,
    allowed_origins: list[str] | None = None,
    max_history_turns: int = DEFAULT_MAX_HISTORY_TURNS,
    max_history_chars: int = DEFAULT_MAX_HISTORY_CHARS,
    planner: Planner | None = None,
    plan_timeout_seconds: float = DEFAULT_PLAN_TIMEOUT_SECONDS,
    planner_mode: str = "generative",
) -> FastAPI:
    app = FastAPI(title="Cite-Path-Tracer generation server")
    tokens = token_store or TokenStore()
    conversations = conversation_store or ConversationStore()
    gen = generator or make_generator(os.environ.get("GENERATOR", "stub"))
    plan_with = planner or make_planner(gen, planner_mode)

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

    @app.post("/v1/plan")
    async def plan(request: PlanRequest, user_key: str = Depends(current_user)):
        """질의 계획. 항상 SSE로 응답한다.

        - 첫 이벤트 `{"plan": {...}}`.
        - action이 `retrieve`면 `{"done": true}`로 끝낸다. 대화 이력에는 아무것도 쓰지 않는다
          (근거를 붙여 `/v1/chat`으로 다시 올 때 질문이 한 번만 기록된다).
        - action이 `no_retrieval`이면 같은 스트림에서 근거 없는 직접 답변을 이어 보내고, 질문·답변을 이력에 남긴다.
        - 계획 실패(타임아웃, 해석 불가)는 `{"error": ...}`. 클라이언트는 기존 검색 흐름으로 대체한다.
        """
        history = conversations.history(
            user_key, request.conversationId, max_history_turns, max_history_chars
        )
        logger.info(
            "plan conversation=%s question_chars=%d history_turns=%d planner=%s",
            request.conversationId,
            len(request.question),
            len(history),
            plan_with.name,
        )

        async def events() -> AsyncIterator[str]:
            try:
                result = await asyncio.wait_for(
                    plan_with.plan(request.question, history), timeout=plan_timeout_seconds
                )
            except Exception as exc:  # 타임아웃 포함. 질문 본문이 섞일 수 있어 예외 메시지는 남기지 않는다.
                logger.error("plan failed: %s", type(exc).__name__)
                yield _sse({"error": "검색 계획을 만들지 못했습니다."})
                return
            logger.info(
                "plan result action=%s queries=%d scopes=%s path=%s",
                result.action,
                len(result.queries),
                ",".join(q.scope for q in result.queries),
                (result.trace or {}).get("path", "-"),
            )
            yield _sse({"plan": result.to_json()})
            if result.action != "no_retrieval":
                yield _sse({"done": True})
                return
            parts: list[str] = []
            try:
                async for piece in gen.stream(build_direct_input(request.question, history)):
                    parts.append(piece)
                    yield _sse({"chunk": piece})
            except Exception as exc:
                logger.error("direct generation failed: %s", type(exc).__name__)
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
    plan_timeout = float(os.environ.get("PLAN_TIMEOUT_SECONDS", DEFAULT_PLAN_TIMEOUT_SECONDS))
    return create_app(
        allowed_origins=origins or None,
        max_history_turns=turns,
        max_history_chars=chars,
        plan_timeout_seconds=plan_timeout,
        planner_mode=(os.environ.get("PLANNER_MODE") or "generative").strip().lower(),
    )


app = _app_from_env()
