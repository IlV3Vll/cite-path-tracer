"""Decisions 하이브리드 계획기 테스트. 실제 제공자 없이 가짜 `decide`와 가짜 OpenAI 호환 서버로 확인한다."""
import json
import unittest

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.decider import (
    QUESTIONS,
    DecisionPlanner,
    build_decision_input,
    read_signals,
)
from app.generator import OpenAICompatibleGenerator
from app.main import create_app
from app.planner import K_BY_QUERY_COUNT, MAX_QUERY_CHARS, Plan, PlanError, PlanQuery, StubPlanner, make_planner
from app.store import Turn
from tests.helpers import live_server, parse_sse, request


def answers(p_no=0.02, p_global=0.05, p_dep=0.02, p_comp=0.02):
    """Decisions 응답의 answers(문서의 응답 예시 형식)."""
    return [
        {"type": "choice", "name": "action", "choice": "retrieve" if p_no < 0.5 else "no_retrieval", "confidence": 0.9,
         "probabilities": [{"value": "retrieve", "probability": 1 - p_no}, {"value": "no_retrieval", "probability": p_no}]},
        {"type": "choice", "name": "scope", "choice": "local", "confidence": 0.9,
         "probabilities": [{"value": "local", "probability": 1 - p_global}, {"value": "global", "probability": p_global}]},
        {"type": "predicate", "name": "depends_on_history", "probability": p_dep},
        {"type": "predicate", "name": "is_compound", "probability": p_comp},
    ]


class FakeGenerative:
    """생성형 계획기 대역. 호출 횟수를 센다."""

    name = "fake-generative"

    def __init__(self):
        self.calls = 0

    async def plan(self, question, history):
        self.calls += 1
        return Plan("retrieve", [PlanQuery("q1", "풀어 쓴 질의", "local", 5)], "generative")


def planner_with(result, **kw):
    """result: answers 리스트 또는 예외."""
    seen = []

    async def decide(text, questions):
        seen.append((text, questions))
        if isinstance(result, Exception):
            raise result
        return result

    generative = FakeGenerative()
    return DecisionPlanner(decide, generative, **kw), generative, seen


class ReadSignalsTest(unittest.TestCase):
    def test_reads_four_probabilities(self):
        s = read_signals(answers(p_no=0.1, p_global=0.8, p_dep=0.2, p_comp=0.3))
        self.assertEqual(s, {"p_no_retrieval": 0.1, "p_global": 0.8, "p_depends": 0.2, "p_compound": 0.3})

    def test_missing_question_is_an_error(self):
        with self.assertRaises(PlanError):
            read_signals(answers()[:3])

    def test_refusal_is_an_error(self):
        broken = answers()
        broken[2] = {"type": "refusal", "name": "depends_on_history"}
        with self.assertRaises(PlanError):
            read_signals(broken)

    def test_missing_probability_is_an_error(self):
        broken = answers()
        del broken[0]["probabilities"]
        with self.assertRaises(PlanError):
            read_signals(broken)

    def test_question_set_matches_the_names_read(self):
        self.assertEqual([q["name"] for q in QUESTIONS], ["action", "scope", "depends_on_history", "is_compound"])
        self.assertEqual(len({q["name"] for q in QUESTIONS}), 4)  # 문서: 질문마다 고유한 name


class DecisionPlannerTest(unittest.IsolatedAsyncioTestCase):
    async def test_self_contained_question_is_searched_verbatim_without_generation(self):
        planner, generative, _ = planner_with(answers())
        plan = await planner.plan("  Which optimizer do they use?  ", [])
        self.assertEqual(plan.action, "retrieve")
        self.assertEqual([(q.text, q.scope, q.k) for q in plan.queries],
                         [("Which optimizer do they use?", "local", K_BY_QUERY_COUNT[1])])
        self.assertEqual(generative.calls, 0)
        self.assertEqual(plan.trace["path"], "decisions")

    async def test_global_scope_when_probability_is_high(self):
        planner, _, _ = planner_with(answers(p_global=0.9))
        plan = await planner.plan("이 논문의 주제가 뭐야?", [])
        self.assertEqual(plan.queries[0].scope, "global")

    async def test_no_retrieval_only_above_threshold(self):
        planner, generative, _ = planner_with(answers(p_no=0.95))
        plan = await planner.plan("안녕", [])
        self.assertEqual((plan.action, plan.queries), ("no_retrieval", []))
        self.assertEqual(generative.calls, 0)

    async def test_uncertain_no_retrieval_still_retrieves(self):
        planner, _, _ = planner_with(answers(p_no=0.69))  # 문턱 0.7 미만 → 검색(fail-open)
        plan = await planner.plan("BLEU 점수는 어떻게 계산해?", [])
        self.assertEqual(plan.action, "retrieve")

    async def test_history_dependent_question_goes_to_generative_planner(self):
        planner, generative, _ = planner_with(answers(p_dep=0.6))
        plan = await planner.plan("그건 어떻게 했어?", [Turn("데이터셋은?", "WMT입니다.")])
        self.assertEqual(generative.calls, 1)
        self.assertEqual(plan.queries[0].text, "풀어 쓴 질의")
        self.assertEqual(plan.trace["path"], "generative")
        self.assertAlmostEqual(plan.trace["p_depends"], 0.6)

    async def test_dependence_is_ignored_when_there_is_no_history(self):
        # 평가에서 맥락 없는 질문("데이터셋은 뭘 썼어?")이 의존 확률 0.3 이상으로 나온 경우가 이력 없는 질문 132건 중 37건이었다.
        planner, generative, _ = planner_with(answers(p_dep=0.9))
        plan = await planner.plan("데이터셋은 뭘 썼어?", [])
        self.assertEqual(generative.calls, 0)
        self.assertEqual(plan.queries[0].text, "데이터셋은 뭘 썼어?")
        self.assertEqual(plan.trace["path"], "decisions")
        self.assertTrue(plan.trace["depends_ignored"])

    async def test_dependence_without_history_does_not_hide_a_compound_question(self):
        planner, generative, _ = planner_with(answers(p_dep=0.9, p_comp=0.8))
        await planner.plan("데이터셋은 뭐고 평가 지표는 뭐야?", [])
        self.assertEqual(generative.calls, 1)

    async def test_compound_question_goes_to_generative_planner(self):
        planner, generative, _ = planner_with(answers(p_comp=0.4))
        await planner.plan("데이터셋은 뭐고 평가 지표는 뭐야?", [])
        self.assertEqual(generative.calls, 1)

    async def test_decisions_failure_falls_back_to_generative_and_records_only_the_error_type(self):
        for failure in (RuntimeError("secret question text"), [{"type": "refusal", "name": "action"}]):
            planner, generative, _ = planner_with(failure)
            plan = await planner.plan("질문", [])
            self.assertEqual(generative.calls, 1)
            self.assertEqual(plan.trace["path"], "generative")
            self.assertNotIn("secret", json.dumps(plan.trace))
            self.assertIn("decisions_error", plan.trace)

    async def test_generative_failure_propagates_so_the_client_can_fall_back(self):
        class Boom:
            name = "boom"

            async def plan(self, question, history):
                raise PlanError("해석 불가")

        async def decide(text, questions):
            raise RuntimeError("x")

        with self.assertRaises(PlanError):
            await DecisionPlanner(decide, Boom()).plan("q", [])

    async def test_long_question_is_capped_like_generated_queries(self):
        planner, _, _ = planner_with(answers())
        plan = await planner.plan("가" * (MAX_QUERY_CHARS + 50), [])
        self.assertEqual(len(plan.queries[0].text), MAX_QUERY_CHARS)

    async def test_thresholds_are_configurable(self):
        planner, generative, _ = planner_with(answers(p_dep=0.4), generate_if_depends=0.5)
        await planner.plan("q", [])
        self.assertEqual(generative.calls, 0)

    async def test_input_has_history_with_truncated_answers_and_the_question(self):
        planner, _, seen = planner_with(answers())
        await planner.plan("그럼 두 번째는?", [Turn("첫 질문", "가" * 500)])
        text, questions = seen[0]
        self.assertIn("[사용자 질문]\n그럼 두 번째는?", text)
        self.assertIn("첫 질문", text)
        self.assertNotIn("가" * 301, text)
        self.assertIs(questions, QUESTIONS)

    def test_input_marks_empty_history(self):
        self.assertIn("[이전 대화]\n(없음)", build_decision_input("q", []))


class PlannerFactoryTest(unittest.TestCase):
    def test_default_is_generative(self):
        self.assertNotIsInstance(make_planner(object()), DecisionPlanner)

    def test_decisions_mode_needs_a_generator_with_decide(self):
        with self.assertRaises(ValueError):
            make_planner(object(), "decisions")  # complete·decide 둘 다 없음
        with self.assertRaises(ValueError):
            make_planner(object(), "nope")

    def test_decisions_mode_builds_hybrid(self):
        class Gen:
            async def complete(self, messages, max_tokens=0):
                return "{}"

            async def decide(self, text, questions):
                return []

        self.assertIsInstance(make_planner(Gen(), "decisions"), DecisionPlanner)


def fake_decisions_provider(captured, response=None, status=200):
    app = FastAPI()

    @app.post("/v1/decisions")
    async def decisions(request: Request):
        captured.append({"auth": request.headers.get("authorization"), "body": await request.json()})
        return JSONResponse(response if response is not None else {"answers": answers()}, status_code=status)

    return app


class AdapterDecideTest(unittest.IsolatedAsyncioTestCase):
    def gen(self, base, **kw):
        from openai import AsyncOpenAI

        client = AsyncOpenAI(base_url=base + "/v1", api_key="k", max_retries=0)
        self.addAsyncCleanup(client.close)
        return OpenAICompatibleGenerator(model="m", api_key="k", base_url=base + "/v1", client=client, **kw)

    async def test_sends_model_input_and_questions_and_returns_answers(self):
        captured = []
        with live_server(fake_decisions_provider(captured)) as base:
            result = await self.gen(base).decide("입력", QUESTIONS)
        sent = captured[0]
        self.assertEqual(sent["auth"], "Bearer k")
        self.assertEqual(sent["body"], {"model": "gpt-6-luna", "input": "입력", "questions": QUESTIONS})
        self.assertEqual(result, answers())

    async def test_model_is_separate_from_llm_model(self):
        captured = []
        with live_server(fake_decisions_provider(captured)) as base:
            await self.gen(base, decisions_model="other").decide("x", QUESTIONS)
        self.assertEqual(captured[0]["body"]["model"], "other")

    async def test_http_error_and_malformed_body_raise(self):
        with live_server(fake_decisions_provider([], {"error": {"message": "nope"}}, status=404)) as base:
            with self.assertRaises(Exception):
                await self.gen(base).decide("x", QUESTIONS)
        with live_server(fake_decisions_provider([], {"unexpected": 1})) as base:
            with self.assertRaises(ValueError):
                await self.gen(base).decide("x", QUESTIONS)

    async def test_end_to_end_planner_over_http(self):
        captured = []
        with live_server(fake_decisions_provider(captured, {"answers": answers(p_global=0.9)})) as base:
            gen = self.gen(base)
            planner = DecisionPlanner(gen.decide, StubPlanner())
            plan = await planner.plan("이 논문의 기여는?", [])
        self.assertEqual((plan.action, plan.queries[0].scope, plan.trace["path"]), ("retrieve", "global", "decisions"))


class PlanApiContractTest(unittest.TestCase):
    def test_response_shape_is_unchanged_and_trace_is_not_exposed(self):
        planner, _, _ = planner_with(answers())
        with live_server(create_app(planner=planner)) as base:
            token = json.loads(request(base, "/v1/session")[2])["token"]
            body = {"conversationId": "conv-00000001", "question": "What datasets are used?"}
            events = parse_sse(request(base, "/v1/plan", body, token)[2])
        plan = next(e["plan"] for e in events if "plan" in e)
        self.assertEqual(set(plan), {"action", "queries", "reason"})
        self.assertEqual(set(plan["queries"][0]), {"id", "text", "scope", "k"})
        self.assertEqual(plan["queries"][0]["text"], "What datasets are used?")
        self.assertNotIn("trace", json.dumps(events))
