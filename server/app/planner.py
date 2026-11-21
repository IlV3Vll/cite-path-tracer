"""질의 계획기 (docs/02 §2.9 `/v1/plan`, 결정 D-22~D-24).

질문과 이전 대화를 보고 (1) 논문 본문 검색이 필요한지, (2) 필요하면 어떤 검색어 목록으로 검색할지 정한다.
서버는 논문 본문을 모른다(D-1). 계획기는 검색을 하지 않고, 클라이언트가 이 계획대로 로컬에서 검색한다.

계획기와 답변 생성기는 시그니처가 분리되어 있다(`Planner.plan` / `Generator.stream`). 지금은 같은 모델을 쓴다(D-16 유지).

k 정책: 질의별 k는 LLM이 고르지 않고 서버가 질의 개수로 정한다(`K_BY_QUERY_COUNT`).
LLM이 말하는 k는 근거 없는 추측이고, 클라이언트 페이로드 상한(근거 10건)을 넘기기 쉽기 때문이다.
표의 값은 튜닝한 값이 아니다. 평가 스크립트(experiments/query-routing)로 검증한 뒤 바꾼다.
"""
from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from .prompt import build_planner_messages
from .store import Turn

MAX_QUERIES = 4
MAX_QUERY_CHARS = 500
MAX_REASON_CHARS = 200

# 질의 개수 → 질의당 k. 총합이 클라이언트 근거 상한(10건) 이하가 되도록 잡았다. 임시 값.
K_BY_QUERY_COUNT: dict[int, int] = {1: 5, 2: 5, 3: 3, 4: 2}

ACTIONS = ("retrieve", "no_retrieval")
SCOPES = ("local", "global")


class PlanError(Exception):
    """계획기 출력을 계획으로 해석할 수 없을 때."""


@dataclass(frozen=True)
class PlanQuery:
    id: str
    text: str
    scope: str
    k: int


@dataclass(frozen=True)
class Plan:
    action: str
    queries: list[PlanQuery]
    reason: str
    # 평가·로그용 진단 정보(어느 경로로 만들었는지, 분류 확률). 응답(`to_json`)에는 싣지 않는다.
    trace: dict[str, Any] | None = field(default=None, compare=False)

    def to_json(self) -> dict[str, Any]:
        return {
            "action": self.action,
            "queries": [
                {"id": q.id, "text": q.text, "scope": q.scope, "k": q.k} for q in self.queries
            ],
            "reason": self.reason,
        }


_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _extract_json(raw: str) -> dict[str, Any]:
    text = _FENCE.sub("", raw.strip())
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise PlanError("JSON 객체가 없다")
    try:
        value = json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise PlanError("JSON 파싱 실패") from exc
    if not isinstance(value, dict):
        raise PlanError("JSON 객체가 아니다")
    return value


def parse_plan(raw: str) -> Plan:
    """LLM 출력 텍스트를 검증된 Plan으로 바꾼다. 해석할 수 없으면 PlanError(→ 클라이언트가 기존 검색으로 대체)."""
    data = _extract_json(raw)
    action = data.get("action")
    if action not in ACTIONS:
        raise PlanError("알 수 없는 action")
    reason = data.get("reason")
    reason = reason.strip()[:MAX_REASON_CHARS] if isinstance(reason, str) else ""
    if action == "no_retrieval":
        return Plan(action, [], reason)

    items = data.get("queries")
    if not isinstance(items, list):
        raise PlanError("queries가 배열이 아니다")
    seen: set[str] = set()
    parsed: list[tuple[str, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        text = text.strip()[:MAX_QUERY_CHARS]
        if text in seen:
            continue
        seen.add(text)
        scope = item.get("scope")
        parsed.append((text, scope if scope in SCOPES else "local"))
        if len(parsed) == MAX_QUERIES:
            break
    if not parsed:
        raise PlanError("유효한 검색어가 없다")
    k = K_BY_QUERY_COUNT[len(parsed)]
    queries = [PlanQuery(f"q{i + 1}", text, scope, k) for i, (text, scope) in enumerate(parsed)]
    return Plan("retrieve", queries, reason)


class Planner(Protocol):
    name: str

    async def plan(self, question: str, history: list[Turn]) -> Plan: ...


class StubPlanner:
    """LLM을 호출하지 않는 개발용 계획기. 질문 그대로 한 번 검색하는 계획을 돌려준다(현재 클라이언트 동작과 같다)."""

    name = "stub"

    async def plan(self, question: str, history: list[Turn]) -> Plan:
        text = question.strip()[:MAX_QUERY_CHARS]
        return Plan("retrieve", [PlanQuery("q1", text, "local", K_BY_QUERY_COUNT[1])], "stub")


class CompletionPlanner:
    """메시지 목록을 받아 완성된 텍스트를 돌려주는 함수(non-streaming)를 이용하는 계획기."""

    name = "completion"

    def __init__(self, complete: Callable[[list[dict[str, str]]], Awaitable[str]]) -> None:
        self._complete = complete

    async def plan(self, question: str, history: list[Turn]) -> Plan:
        raw = await self._complete(build_planner_messages(question, history))
        return parse_plan(raw)


PLANNER_MODES = ("generative", "decisions")


def make_planner(generator: Any, mode: str = "generative") -> Planner:
    """생성기가 `complete(messages)`를 제공하면(같은 모델) 그것으로 계획하고, 아니면 스텁을 쓴다.

    mode `decisions`(PROPOSED)는 분류를 Decisions API로 하고 검색어 생성이 필요한 질문만 생성형 계획기에 맡긴다.
    생성기가 `decide`를 제공하지 않으면(스텁, 다른 제공자 어댑터) 조용히 바꾸지 않고 오류로 알린다.
    """
    if mode not in PLANNER_MODES:
        raise ValueError(f"PLANNER_MODE는 {PLANNER_MODES} 중 하나여야 합니다: {mode!r}")
    complete = getattr(generator, "complete", None)
    generative: Planner = CompletionPlanner(complete) if callable(complete) else StubPlanner()
    if mode == "generative":
        return generative
    decide = getattr(generator, "decide", None)
    if not callable(decide):
        raise ValueError("PLANNER_MODE=decisions는 Decisions API를 호출할 수 있는 생성기(GENERATOR=openai)가 필요합니다.")
    from .decider import DecisionPlanner  # 순환 import를 피한다

    return DecisionPlanner(decide, generative)
