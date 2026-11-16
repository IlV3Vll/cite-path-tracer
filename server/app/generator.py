"""답변 생성기 인터페이스.

실제 LLM 제공자 어댑터는 아직 없다. 제공자 선택, 비용, 외부 서비스 접속은 승인이 필요한 항목이기 때문이다.
승인되면 이 인터페이스를 구현하는 어댑터를 추가한다. 지금은 개발·통합 검증용 스텁만 있다.
"""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Protocol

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


def make_generator(name: str) -> Generator:
    if name == "stub":
        return StubGenerator()
    raise ValueError(f"지원하지 않는 생성기: {name!r} (현재는 'stub'만 있다)")
