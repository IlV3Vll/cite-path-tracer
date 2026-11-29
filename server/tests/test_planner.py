"""질의 계획기 단위 테스트: 출력 해석·검증, k 정책, 프롬프트 구성."""
import unittest

from app.planner import (
    K_BY_QUERY_COUNT,
    MAX_QUERIES,
    CompletionPlanner,
    PlanError,
    StubPlanner,
    make_planner,
    parse_plan,
)
from app.prompt import build_direct_input, build_planner_messages
from app.store import Turn


class ParsePlanTest(unittest.TestCase):
    def test_retrieve_plan(self):
        plan = parse_plan(
            '{"action":"retrieve","queries":[{"text":"학습률 스케줄","scope":"local"}],"reason":"방법 질문"}'
        )
        self.assertEqual(plan.action, "retrieve")
        self.assertEqual(len(plan.queries), 1)
        q = plan.queries[0]
        self.assertEqual((q.id, q.text, q.scope, q.k), ("q1", "학습률 스케줄", "local", K_BY_QUERY_COUNT[1]))

    def test_no_retrieval_drops_queries(self):
        plan = parse_plan('{"action":"no_retrieval","queries":[{"text":"x","scope":"local"}],"reason":"일반 개념"}')
        self.assertEqual(plan.action, "no_retrieval")
        self.assertEqual(plan.queries, [])

    def test_accepts_code_fence_and_surrounding_text(self):
        raw = '계획입니다:\n```json\n{"action":"retrieve","queries":[{"text":"a"}]}\n```'
        plan = parse_plan(raw)
        self.assertEqual(plan.queries[0].scope, "local")  # scope 누락은 local

    def test_k_is_assigned_by_server_not_by_llm(self):
        raw = '{"action":"retrieve","queries":[{"text":"a","scope":"local","k":99},{"text":"b","scope":"global","k":99}]}'
        plan = parse_plan(raw)
        self.assertEqual([q.k for q in plan.queries], [K_BY_QUERY_COUNT[2]] * 2)
        self.assertEqual(plan.queries[1].scope, "global")

    def test_total_k_never_exceeds_evidence_limit(self):
        for n, k in K_BY_QUERY_COUNT.items():
            self.assertLessEqual(n * k, 10)

    def test_caps_and_dedupes_queries(self):
        items = ",".join(f'{{"text":"q{i}"}}' for i in range(8)) + ',{"text":"q0"}'
        plan = parse_plan('{"action":"retrieve","queries":[' + items + "]}")
        self.assertEqual(len(plan.queries), MAX_QUERIES)
        self.assertEqual(len({q.text for q in plan.queries}), MAX_QUERIES)

    def test_invalid_outputs_raise(self):
        for raw in (
            "",
            "설명만 있다",
            "[1,2]",
            '{"action":"search","queries":[]}',
            '{"action":"retrieve","queries":[]}',
            '{"action":"retrieve","queries":[{"text":"   "},{"scope":"local"},"x"]}',
            '{"action":"retrieve","queries":"a"}',
            '{"action":"retrieve",',
        ):
            with self.subTest(raw=raw):
                with self.assertRaises(PlanError):
                    parse_plan(raw)

    def test_long_query_and_reason_are_truncated(self):
        plan = parse_plan('{"action":"retrieve","queries":[{"text":"' + "가" * 900 + '"}],"reason":"' + "나" * 900 + '"}')
        self.assertEqual(len(plan.queries[0].text), 500)
        self.assertEqual(len(plan.reason), 200)


class PlannerWiringTest(unittest.IsolatedAsyncioTestCase):
    async def test_stub_planner_retrieves_with_question(self):
        plan = await StubPlanner().plan(" 질문 ", [])
        self.assertEqual((plan.action, plan.queries[0].text, plan.queries[0].k), ("retrieve", "질문", 5))

    async def test_make_planner_uses_complete_when_available(self):
        calls = []

        class Gen:
            name = "g"

            async def complete(self, messages):
                calls.append(messages)
                return '{"action":"no_retrieval","queries":[]}'

        planner = make_planner(Gen())
        self.assertIsInstance(planner, CompletionPlanner)
        plan = await planner.plan("Transformer가 뭐야?", [Turn("이전", "답")])
        self.assertEqual(plan.action, "no_retrieval")
        self.assertEqual(calls[0][0]["role"], "system")

    def test_make_planner_falls_back_to_stub(self):
        class Gen:
            name = "g"

        self.assertIsInstance(make_planner(Gen()), StubPlanner)


class PromptTest(unittest.TestCase):
    def test_planner_messages_include_history_with_truncated_answers(self):
        msgs = build_planner_messages("그럼 두 번째는?", [Turn("Q1", "가" * 1000)])
        user = msgs[1]["content"]
        self.assertIn("Q1", user)
        self.assertIn("그럼 두 번째는?", user)
        self.assertLess(len(user), 600)  # 긴 이전 답변은 잘린다

    def test_planner_messages_without_history(self):
        self.assertIn("(없음)", build_planner_messages("q", [])[1]["content"])

    def test_direct_input_has_no_evidence_and_keeps_history_order(self):
        gen = build_direct_input("번역해줘", [Turn("Q1", "A1")])
        self.assertEqual(gen.evidence_ids, [])
        self.assertEqual([m["role"] for m in gen.messages], ["system", "user", "assistant", "user"])
        self.assertEqual(gen.messages[-1]["content"], "번역해줘")
        self.assertNotIn("[근거]", gen.messages[-1]["content"])


if __name__ == "__main__":
    unittest.main()
