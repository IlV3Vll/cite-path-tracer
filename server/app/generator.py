"""답변 생성기 인터페이스와 구현.

- `stub`: LLM을 호출하지 않는 개발·통합 검증용.
- `openai`: OpenAI 호환 chat completions 스트리밍. 기존 backend와 같은 방식(OpenAI SDK + Groq 호환 엔드포인트,
  모델은 환경변수 LLM_MODEL)을 그대로 쓰되 제공자를 환경변수로 바꿀 수 있다.
  이 어댑터를 켜면 질문, 근거 문단, 참고문헌 서지정보, 이전 대화(질문·답변)가 LLM 제공자로 전달된다.
"""
from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from typing import Any, Protocol

from .prompt import GenerationInput


class Generator(Protocol):
    name: str

    def stream(self, generation: GenerationInput) -> AsyncIterator[str]: ...


class StubGenerator:
    """LLM을 호출하지 않는다. 받은 근거 ID만 나열하는 고정 응답을 조각으로 돌려준다(근거 본문은 되풀이하지 않는다)."""

    name = "stub"

    async def stream(self, generation: GenerationInput) -> AsyncIterator[str]:
        ids = ", ".join(generation.evidence_ids)
        text = (
            "[스텁 생성기 응답: 실제 LLM이 연결되어 있지 않습니다] "
            f"근거 {len(generation.evidence_ids)}건({ids})을 서버가 받았습니다. "
            "답변 생성은 LLM 제공자 연결 후 동작합니다."
        )
        for i in range(0, len(text), 24):
            await asyncio.sleep(0)
            yield text[i : i + 24]


DEFAULT_LLM_MODEL = "openai/gpt-oss-120b"
DEFAULT_LLM_BASE_URL = "https://api.groq.com/openai/v1"
PLANNER_MAX_TOKENS = 1024
TOKEN_PARAMS = ("max_tokens", "max_completion_tokens")
SERVICE_TIERS = ("auto", "default", "flex", "priority")
DEFAULT_DECISIONS_MODEL = "gpt-6-luna"  # Decisions API가 지원하는 모델(문서 기준 이것 하나)


class OpenAICompatibleGenerator:
    """OpenAI 호환 API로 답변을 스트리밍한다(기존 backend/server.py와 같은 temperature 0, max_tokens 4096)."""

    name = "openai-compatible"

    def __init__(
        self,
        model: str,
        api_key: str,
        base_url: str,
        temperature: float = 0,
        max_tokens: int = 4096,
        client: Any = None,
        token_param: str = "max_tokens",
        send_temperature: bool = True,
        temperature_override: float | None = None,
        service_tier: str | None = None,
        flex_fallback: bool = False,
        decisions_model: str = DEFAULT_DECISIONS_MODEL,
    ) -> None:
        if token_param not in TOKEN_PARAMS:
            raise ValueError(f"token_param은 {TOKEN_PARAMS} 중 하나여야 합니다: {token_param!r}")
        if service_tier is not None and service_tier not in SERVICE_TIERS:
            raise ValueError(f"service_tier는 {SERVICE_TIERS} 중 하나여야 합니다: {service_tier!r}")
        if client is None:
            from openai import AsyncOpenAI  # 지연 import: stub만 쓸 때는 SDK가 없어도 된다

            client = AsyncOpenAI(base_url=base_url, api_key=api_key)
        self._client = client
        self._model = model
        self._temperature = temperature
        self._max_tokens = max_tokens
        self._token_param = token_param
        self._send_temperature = send_temperature
        self._temperature_override = temperature_override
        self._service_tier = service_tier
        self._flex_fallback = flex_fallback
        self._decisions_model = decisions_model

    def request_params(self, max_tokens: int, temperature: float) -> dict[str, Any]:
        """제공자별 파라미터 차이를 한 곳에서 처리한다. 일부 모델(OpenAI 신형 등)은 `max_tokens` 대신
        `max_completion_tokens`만 받고 temperature는 기본값(1)만 허용한다. 기본값은 기존 동작(max_tokens, 호출별 temperature 전송)이다.
        temperature_override가 있으면 모든 호출에 그 값을 보낸다(예: 1)."""
        params: dict[str, Any] = {self._token_param: max_tokens}
        if self._send_temperature:
            params["temperature"] = temperature if self._temperature_override is None else self._temperature_override
        if self._service_tier:
            params["service_tier"] = self._service_tier
        return params

    async def _create(self, **kwargs: Any) -> Any:
        """chat completions 호출. Flex에서 자원 부족(429)이면, 설정했을 때만 같은 요청을 표준 처리로 한 번 다시 보낸다.

        Flex의 429는 과금되지 않지만 표준으로 재시도하면 표준 단가가 든다. 사용자가 보는 경로(답변 스트리밍)에서
        Flex를 쓰면 느려지므로 오프라인 평가용이다(`LLM_SERVICE_TIER=flex`). 기본값은 서비스 등급을 보내지 않는다.
        """
        try:
            return await self._client.chat.completions.create(**kwargs)
        except Exception as exc:
            if not (self._flex_fallback and self._service_tier == "flex" and getattr(exc, "status_code", None) == 429):
                raise
        kwargs.pop("service_tier", None)
        return await self._client.chat.completions.create(**kwargs)

    async def stream(self, generation: GenerationInput) -> AsyncIterator[str]:
        response = await self._create(
            model=self._model,
            messages=generation.messages,
            stream=True,
            **self.request_params(self._max_tokens, self._temperature),
        )
        async for event in response:
            if not event.choices:
                continue
            # 추론 모델의 reasoning 델타는 content가 아니므로 사용자에게 보내지 않는다.
            piece = event.choices[0].delta.content
            if piece:
                yield piece


    async def decide(self, input_text: str, questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Decisions API(`POST /decisions`)로 질문별 확률을 받는다(분류용, 자유 형식 텍스트는 못 만든다).

        SDK 버전에 `decisions` 메서드가 없어도 되도록 일반 `post`를 쓴다. OpenAI 엔드포인트에서 `gpt-6-luna`만 지원한다고
        문서에 있어(미검증) 모델은 `LLM_MODEL`과 따로 `DECISIONS_MODEL`로 지정한다. 출력 토큰은 과금되지 않는다고 한다.
        """
        response = await self._client.post(
            "/decisions",
            cast_to=object,
            body={"model": self._decisions_model, "input": input_text, "questions": questions},
        )
        answers = response.get("answers") if isinstance(response, dict) else None
        if not isinstance(answers, list):
            raise ValueError("decisions 응답에 answers가 없다")
        return answers

    async def complete(self, messages: list[dict[str, str]], max_tokens: int = PLANNER_MAX_TOKENS) -> str:
        """스트리밍 없이 한 번에 완성된 텍스트를 받는다(질의 계획기용, 같은 모델·다른 시그니처).

        추론 모델은 reasoning 토큰도 max_tokens를 쓰므로 답변 생성보다 작게 잡되 너무 작지 않게 둔다(임시 값).
        """
        response = await self._create(
            model=self._model,
            messages=messages,
            stream=False,
            **self.request_params(max_tokens, 0),
        )
        if not response.choices:
            return ""
        return response.choices[0].message.content or ""


def _temperature_options(raw: str | None) -> dict[str, Any]:
    """LLM_TEMPERATURE: 비어 있으면 기존 동작, 숫자면 모든 호출에 그 값을 보냄, omit이면 보내지 않음."""
    value = (raw or "").strip().lower()
    if not value:
        return {}
    if value in ("omit", "none"):
        return {"send_temperature": False}
    try:
        return {"temperature_override": float(value)}
    except ValueError:
        raise ValueError(f"LLM_TEMPERATURE는 숫자 또는 omit이어야 합니다: {raw!r}") from None


def make_generator(name: str) -> Generator:
    if name == "stub":
        return StubGenerator()
    if name in ("openai", "groq"):
        api_key = os.environ.get("LLM_API_KEY") or os.environ.get("GROQ_API_KEY")
        if not api_key:
            raise ValueError("LLM_API_KEY(또는 GROQ_API_KEY) 환경변수가 필요합니다.")
        return OpenAICompatibleGenerator(
            model=os.environ.get("LLM_MODEL") or DEFAULT_LLM_MODEL,
            api_key=api_key,
            base_url=os.environ.get("LLM_BASE_URL") or DEFAULT_LLM_BASE_URL,
            token_param=os.environ.get("LLM_TOKEN_PARAM") or "max_tokens",
            service_tier=(os.environ.get("LLM_SERVICE_TIER") or "").strip().lower() or None,
            flex_fallback=(os.environ.get("LLM_FLEX_FALLBACK") or "").strip().lower() in ("1", "true", "yes"),
            decisions_model=os.environ.get("DECISIONS_MODEL") or DEFAULT_DECISIONS_MODEL,
            **_temperature_options(os.environ.get("LLM_TEMPERATURE")),
        )
    raise ValueError(f"지원하지 않는 생성기: {name!r} ('stub', 'openai')")
