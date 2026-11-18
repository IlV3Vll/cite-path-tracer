"""`POST /v1/plan` 계약 테스트: SSE 형식, 이력 규칙, 실패 처리, 로그."""
import asyncio
import json
import logging
import unittest

from app.generator import StubGenerator
from app.main import create_app
from app.planner import Plan, PlanError, PlanQuery
from app.store import ConversationStore
from tests.helpers import live_server, parse_sse, request, sample_body

SECRET = "SECRET-QUESTION-TEXT"


class FixedPlanner:
    name = "fixed"

    def __init__(self, plan):
        self._plan = plan
        self.calls = []

    async def plan(self, question, history):
        self.calls.append((question, list(history)))
        return self._plan


class BrokenPlanner:
    name = "broken"

    async def plan(self, question, history):
        raise PlanError(f"{SECRET} 해석 실패")


class SlowPlanner:
    name = "slow"

    async def plan(self, question, history):
        await asyncio.sleep(5)


RETRIEVE = Plan("retrieve", [PlanQuery("q1", "검색어", "local", 5)], "r")
DIRECT = Plan("no_retrieval", [], "일반 개념")


def plan_body(conversation_id="conv-00000001", question="질문"):
    return {"conversationId": conversation_id, "question": question}


class PlanApiTest(unittest.TestCase):
    def token(self, base):
        return json.loads(request(base, "/v1/session")[2])["token"]

    def test_retrieve_plan_event_then_done_and_no_history_written(self):
        store = ConversationStore()
        with live_server(create_app(conversation_store=store, planner=FixedPlanner(RETRIEVE))) as base:
            token = self.token(base)
            status, headers, raw = request(base, "/v1/plan", plan_body(), token)
        self.assertEqual(status, 200)
        self.assertTrue({k.lower(): v for k, v in headers.items()}["content-type"].startswith("text/event-stream"))
        events = parse_sse(raw)
        self.assertEqual(events[0]["plan"]["action"], "retrieve")
        self.assertEqual(events[0]["plan"]["queries"][0], {"id": "q1", "text": "검색어", "scope": "local", "k": 5})
        self.assertEqual(events[-1], {"done": True})
        self.assertFalse(any("chunk" in e for e in events))
        self.assertEqual(store._turns, {})  # 계획 단계는 이력에 쓰지 않는다

    def test_retrieve_then_chat_records_question_once(self):
        store = ConversationStore()
        with live_server(create_app(conversation_store=store, planner=FixedPlanner(RETRIEVE))) as base:
            token = self.token(base)
            request(base, "/v1/plan", plan_body(), token)
            request(base, "/v1/chat", sample_body(question="질문"), token)
        turns = [t for v in store._turns.values() for t in v]
        self.assertEqual(len(turns), 1)

    def test_no_retrieval_streams_direct_answer_and_stores_turn(self):
        store = ConversationStore()
        with live_server(create_app(conversation_store=store, planner=FixedPlanner(DIRECT))) as base:
            token = self.token(base)
            _, _, raw = request(base, "/v1/plan", plan_body(question="Transformer가 뭐야?"), token)
        events = parse_sse(raw)
        self.assertEqual(events[0]["plan"]["action"], "no_retrieval")
        self.assertEqual(events[0]["plan"]["queries"], [])
        self.assertTrue(any("chunk" in e for e in events))
        self.assertEqual(events[-1], {"done": True})
        turns = [t for v in store._turns.values() for t in v]
        self.assertEqual([t.question for t in turns], ["Transformer가 뭐야?"])

    def test_direct_answer_uses_direct_prompt_without_evidence(self):
        seen = []

        class Recording(StubGenerator):
            async def stream(self, generation):
                seen.append(generation)
                async for p in super().stream(generation):
                    yield p

        with live_server(create_app(generator=Recording(), planner=FixedPlanner(DIRECT))) as base:
            token = self.token(base)
            request(base, "/v1/plan", plan_body(question="번역해줘"), token)
        self.assertEqual(seen[0].evidence_ids, [])
        self.assertEqual(seen[0].messages[-1]["content"], "번역해줘")

    def test_planner_receives_history_of_same_conversation(self):
        planner = FixedPlanner(RETRIEVE)
        with live_server(create_app(planner=planner)) as base:
            token = self.token(base)
            request(base, "/v1/chat", sample_body(question="첫 질문"), token)
            request(base, "/v1/plan", plan_body(question="그럼 두 번째는?"), token)
            request(base, "/v1/plan", plan_body(conversation_id="conv-other-0001"), token)
        self.assertEqual([t.question for t in planner.calls[0][1]], ["첫 질문"])
        self.assertEqual(planner.calls[1][1], [])

    def test_planner_failure_returns_generic_error_event(self):
        with live_server(create_app(planner=BrokenPlanner())) as base:
            token = self.token(base)
            status, _, raw = request(base, "/v1/plan", plan_body(question=SECRET), token)
        self.assertEqual(status, 200)
        self.assertEqual(parse_sse(raw), [{"error": "검색 계획을 만들지 못했습니다."}])
        self.assertNotIn(SECRET, raw)

    def test_planner_timeout_returns_error_event(self):
        with live_server(create_app(planner=SlowPlanner(), plan_timeout_seconds=0.1)) as base:
            token = self.token(base)
            _, _, raw = request(base, "/v1/plan", plan_body(), token)
        self.assertEqual(parse_sse(raw), [{"error": "검색 계획을 만들지 못했습니다."}])

    def test_failed_direct_generation_is_not_stored(self):
        class Failing:
            name = "failing"

            async def stream(self, generation):
                raise RuntimeError(SECRET)
                yield ""  # pragma: no cover

        store = ConversationStore()
        with live_server(create_app(generator=Failing(), conversation_store=store, planner=FixedPlanner(DIRECT))) as base:
            token = self.token(base)
            _, _, raw = request(base, "/v1/plan", plan_body(), token)
        self.assertEqual(parse_sse(raw)[-1], {"error": "답변을 생성하는 중 오류가 발생했습니다."})
        self.assertNotIn(SECRET, raw)
        self.assertEqual(store._turns, {})

    def test_default_stub_planner_retrieves_with_question(self):
        with live_server(create_app()) as base:
            token = self.token(base)
            _, _, raw = request(base, "/v1/plan", plan_body(question="저자는 왜 이 방법을 썼나?"), token)
        plan = parse_sse(raw)[0]["plan"]
        self.assertEqual(plan["queries"][0]["text"], "저자는 왜 이 방법을 썼나?")

    def test_auth_and_strict_body(self):
        with live_server(create_app()) as base:
            self.assertEqual(request(base, "/v1/plan", plan_body())[0], 401)
            token = self.token(base)
            self.assertEqual(request(base, "/v1/plan", {**plan_body(), "evidence": []}, token)[0], 422)
            self.assertEqual(request(base, "/v1/plan", plan_body(question="   "), token)[0], 422)
            self.assertEqual(request(base, "/v1/plan", plan_body(conversation_id="짧"), token)[0], 422)

    def test_logs_do_not_contain_question(self):
        records = []

        class Capture(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())

        handler = Capture(level=logging.DEBUG)
        root = logging.getLogger()
        old = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        try:
            for planner in (FixedPlanner(RETRIEVE), FixedPlanner(DIRECT), BrokenPlanner()):
                with live_server(create_app(planner=planner)) as base:
                    token = self.token(base)
                    request(base, "/v1/plan", plan_body(question=SECRET), token)
        finally:
            root.removeHandler(handler)
            root.setLevel(old)
        joined = "\n".join(records)
        self.assertIn("plan conversation=", joined)
        self.assertNotIn(SECRET, joined)
        self.assertNotIn("검색어", joined)  # 계획의 검색어 본문도 남기지 않는다


if __name__ == "__main__":
    unittest.main()
