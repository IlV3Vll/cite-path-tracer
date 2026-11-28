import json
import unittest
from pathlib import Path

import eval_planner as ep
from app.store import Turn

ROWS = [json.loads(line) for line in (Path(__file__).resolve().parent.parent / "data" / "queries_ai_draft.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
BY_ID = {r["id"]: r for r in ROWS}


class LabelTest(unittest.TestCase):
    def test_general_concept_questions_expect_no_retrieval(self):
        bg = [r for r in ROWS if r["id"].startswith("bg-")]
        self.assertEqual(len(bg), 8)
        for r in bg:
            self.assertEqual(ep.expected_label(r), "none", r["id"])

    def test_policy_dependent_and_multi_are_excluded(self):
        for rid in ("fu-06", "fu-07", "fu-08", "mx2-03"):
            self.assertIsNone(ep.expected_label(BY_ID[rid]), rid)

    def test_every_other_row_has_a_label(self):
        unlabeled = [r["id"] for r in ROWS if ep.expected_label(r) is None]
        self.assertEqual(sorted(unlabeled), ["fu-06", "fu-07", "fu-08", "mx2-02", "mx2-03"])

    def test_history_transforms_expect_no_retrieval(self):
        for rid in ("fu-01", "fu-02", "fu-03", "fu-04"):
            self.assertEqual(ep.expected_label(BY_ID[rid]), "none")
            self.assertTrue(BY_ID[rid]["mock_history"])

    def test_mixed_greeting_expects_substantive_part_only(self):
        self.assertEqual(ep.expected_query_count(BY_ID["mixed-01"]), 1)


class HistoryTest(unittest.TestCase):
    def test_to_turns_pairs_user_and_assistant(self):
        turns = ep.to_turns(BY_ID["fu-04"]["mock_history"])
        self.assertEqual(len(turns), 2)
        self.assertIsInstance(turns[0], Turn)
        self.assertEqual(turns[0].question, "이 논문 주제가 뭐야?")

    def test_to_turns_drops_unpaired_tail_and_handles_none(self):
        self.assertEqual(ep.to_turns(None), [])
        self.assertEqual(ep.to_turns([{"role": "user", "content": "q"}]), [])


class SummaryTest(unittest.TestCase):
    def test_summary_counts_costly_errors_separately(self):
        rows = [BY_ID["bg-01"], BY_ID["local-01"] if "local-01" in BY_ID else next(r for r in ROWS if r["type"] == "local")]
        retrieve = {"action": "retrieve", "queries": [{"text": "x", "scope": "local", "k": 5}], "reason": ""}
        direct = {"action": "no_retrieval", "queries": [], "reason": ""}
        results = {rows[0]["id"]: {"plan": retrieve}, rows[1]["id"]: {"plan": direct}}  # 둘 다 틀림
        s = ep.summarize_queries(rows, results)
        self.assertEqual(s["action_accuracy"], 0.0)
        self.assertEqual(s["no_evidence_needed_but_retrieved"], 1)
        self.assertEqual(s["needed_evidence_but_skipped"], 1)


class RelabelTest(unittest.TestCase):
    RELABELED = {"mixed-05", "cm-global-02", "cm-global-03", "adjacent_unanswerable-02", "adjacent_unanswerable-08"}

    def plan(self, scope):
        return {"plan": {"action": "retrieve", "queries": [{"text": "x", "scope": scope, "k": 5}], "reason": ""}}

    def test_only_the_five_post_hoc_items_accept_both_scopes(self):
        got = {r["id"] for r in ROWS if r.get("scope_candidates")}
        self.assertEqual(got, self.RELABELED)
        for rid in self.RELABELED:
            self.assertEqual(set(BY_ID[rid]["scope_candidates"]), {"global", "local"})
            self.assertTrue(BY_ID[rid]["relabel_note"])

    def test_original_label_is_unchanged_so_strict_scoring_still_works(self):
        for rid in ("cm-global-02", "cm-global-03"):
            self.assertEqual(ep.expected_label(BY_ID[rid]), "global")
        self.assertEqual(ep.expected_label(BY_ID["adjacent_unanswerable-02"]), "local")

    def test_strict_and_relaxed_scope_are_reported_separately(self):
        rows = [BY_ID["cm-global-02"], BY_ID["adjacent_unanswerable-02"], BY_ID["global-01"]]
        # 엄격: global 라벨에 local, local 라벨에 global은 틀림. 재라벨이 없는 global-01은 global이면 맞음.
        results = {
            "cm-global-02": self.plan("local"),
            "adjacent_unanswerable-02": self.plan("global"),
            "global-01": self.plan("global"),
        }
        s = ep.summarize_queries(rows, results)
        self.assertEqual(s["scope_n"], 3)
        self.assertAlmostEqual(s["scope_accuracy_among_retrieve"], 0.333, places=3)
        self.assertEqual(s["scope_accuracy_relaxed(사후 재라벨 허용)"], 1.0)
        self.assertEqual(s["scope_rescued_by_relabel"], ["adjacent_unanswerable-02", "cm-global-02"])

    def test_relabel_does_not_rescue_items_without_candidates(self):
        rows = [BY_ID["global-01"]]
        s = ep.summarize_queries(rows, {"global-01": self.plan("local")})
        self.assertEqual(s["scope_accuracy_among_retrieve"], 0.0)
        self.assertEqual(s["scope_accuracy_relaxed(사후 재라벨 허용)"], 0.0)
        self.assertEqual(s["scope_rescued_by_relabel"], [])


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.slept = 0.0

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.slept += seconds
        self.now += seconds


class RateLimiterTest(unittest.TestCase):
    def make(self, rpm, tpm):
        fake = FakeClock()
        return fake, ep.RateLimiter(rpm, tpm, clock=fake.clock, sleep=fake.sleep)

    def test_request_cap_waits_for_the_window(self):
        fake, lim = self.make(rpm=2, tpm=10_000)
        lim.acquire(10)
        lim.acquire(10)
        self.assertEqual(fake.slept, 0)
        lim.acquire(10)  # 세 번째는 첫 요청이 창에서 빠질 때까지 기다린다
        self.assertGreaterEqual(fake.slept, 60.0)
        self.assertLess(fake.slept, 61.0)

    def test_token_cap_waits_even_when_request_count_is_low(self):
        fake, lim = self.make(rpm=100, tpm=1000)
        lim.acquire(600)
        lim.acquire(300)
        self.assertEqual(fake.slept, 0)
        lim.acquire(300)  # 합이 1200이라 앞의 600이 빠질 때까지 기다린다
        self.assertGreaterEqual(fake.slept, 60.0)

    def test_single_call_larger_than_cap_passes_when_window_is_empty(self):
        fake, lim = self.make(rpm=5, tpm=100)
        lim.acquire(5000)
        self.assertEqual(fake.slept, 0)

    def test_charge_counts_without_waiting(self):
        fake, lim = self.make(rpm=100, tpm=1000)
        lim.charge(900)
        self.assertEqual(fake.slept, 0)
        lim.acquire(200)
        self.assertGreaterEqual(fake.slept, 60.0)

    def test_estimate_grows_with_question_and_history(self):
        short = ep.estimate_planner_tokens("안녕", [], 500)
        longer = ep.estimate_planner_tokens("안녕" * 200, [Turn("질문" * 50, "답" * 400)], 500)
        self.assertGreater(short, 500)
        self.assertGreater(longer, short)


class RunMetaTest(unittest.TestCase):
    def test_stub_has_no_model(self):
        self.assertEqual(ep.run_meta("stub"), {"planner": "stub"})

    def test_llm_meta_records_model_and_host_without_key(self):
        import os
        from unittest import mock

        env = {"LLM_MODEL": "some-model", "LLM_BASE_URL": "https://api.example.com/v1", "LLM_API_KEY": "secret"}
        with mock.patch.dict(os.environ, env), mock.patch.object(ep, "load_env_file", lambda: None):
            os.environ.pop("LLM_SERVICE_TIER", None)  # 개발자 환경의 값이 새어 들어오지 않게 한다
            meta = ep.run_meta("llm")
        self.assertEqual(
            meta, {"planner": "llm", "model": "some-model", "provider_host": "api.example.com", "service_tier": "unset"}
        )
        self.assertNotIn("secret", json.dumps(meta))

    def test_llm_meta_records_service_tier(self):
        import os
        from unittest import mock

        env = {"LLM_MODEL": "m", "LLM_BASE_URL": "https://api.example.com/v1", "LLM_SERVICE_TIER": "Flex"}
        with mock.patch.dict(os.environ, env), mock.patch.object(ep, "load_env_file", lambda: None):
            meta = ep.run_meta("llm")
        self.assertEqual(meta["service_tier"], "flex")


class UsageTest(unittest.TestCase):
    def test_usage_dict_reads_cached_and_reasoning_tokens(self):
        from types import SimpleNamespace as NS

        usage = NS(prompt_tokens=621, completion_tokens=220, prompt_tokens_details=NS(cached_tokens=500),
                   completion_tokens_details=NS(reasoning_tokens=150))
        self.assertEqual(ep._usage_dict(usage), {"prompt_tokens": 621, "cached_tokens": 500, "completion_tokens": 220, "reasoning_tokens": 150})

    def test_usage_dict_tolerates_missing_details(self):
        from types import SimpleNamespace as NS

        self.assertEqual(ep._usage_dict(NS(prompt_tokens=10, completion_tokens=2))["cached_tokens"], None)
        self.assertEqual(ep._usage_dict(None), {})


class RateLimitError(Exception):
    """이름만 같으면 되는 가짜(제공자 SDK의 RateLimitError를 유형 이름으로 식별한다)."""


class ScriptedPlanner:
    name = "scripted"

    def __init__(self, fail_keys=(), error=RateLimitError):
        self.fail_keys, self.error, self.calls = set(fail_keys), error, []

    async def plan(self, question, history):
        self.calls.append(question)
        if question in self.fail_keys:
            raise self.error("429")
        return ep.Plan(action="no_retrieval", queries=[], reason="r")


def run(coro):
    import asyncio

    return asyncio.run(coro)


class RunPlansTest(unittest.TestCase):
    def items(self, n):
        return [{"key": f"k{i}", "text": f"q{i}", "history": []} for i in range(n)]

    def test_previous_ok_items_are_not_called_again(self):
        planner = ScriptedPlanner()
        prev = {"k1": {"key": "k1", "plan": {"action": "retrieve", "queries": [], "reason": "old"}, "error": None, "latency_s": 1.0}}
        out = run(ep.run_plans(planner, self.items(3), 1, prev))
        self.assertEqual(planner.calls, ["q0", "q2"])
        self.assertEqual([r["key"] for r in out], ["k0", "k1", "k2"])
        self.assertEqual(out[1]["plan"]["reason"], "old")

    def test_consecutive_rate_limits_skip_the_rest(self):
        planner = ScriptedPlanner(fail_keys={f"q{i}" for i in range(10)})
        out = run(ep.run_plans(planner, self.items(10), 1, None, max_consecutive_errors=3))
        self.assertEqual(len(planner.calls), 3)
        self.assertEqual([r["error"] for r in out[:3]], ["RateLimitError"] * 3)
        self.assertTrue(all(r["error"] == "SkippedAfterRateLimit" for r in out[3:]))

    def test_other_errors_do_not_abort(self):
        planner = ScriptedPlanner(fail_keys={"q0", "q1", "q2"}, error=ValueError)
        out = run(ep.run_plans(planner, self.items(5), 1, None, max_consecutive_errors=2))
        self.assertEqual(len(planner.calls), 5)
        self.assertEqual(sum(1 for r in out if r["plan"]), 2)

    def test_success_resets_the_consecutive_count(self):
        planner = ScriptedPlanner(fail_keys={"q0", "q1", "q3", "q4"})
        out = run(ep.run_plans(planner, self.items(6), 1, None, max_consecutive_errors=3))
        self.assertEqual(len(planner.calls), 6)
        self.assertTrue(all(r["error"] != "SkippedAfterRateLimit" for r in out))

    def test_rate_limit_detail_is_recorded_and_org_id_masked(self):
        class Boom(Exception):
            pass

        err = RateLimitError("Rate limit reached on tokens per day (TPD): Limit 200000 organization org_01abcXYZ")
        err.response = type("R", (), {"headers": {"retry-after": "42"}})()

        class P:
            name = "p"

            async def plan(self, question, history):
                raise err

        out = run(ep.run_plans(P(), self.items(1), 1))
        detail = out[0]["error_detail"]
        self.assertIn("tokens per day (TPD)", detail["message"])
        self.assertNotIn("org_01abcXYZ", detail["message"])
        self.assertEqual(detail["retry_after"], "42")

    def test_load_previous_ok_keeps_only_plans(self):
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "prev.json"
            path.write_text(json.dumps({"all": [
                {"key": "a", "plan": {"action": "retrieve"}, "error": None},
                {"key": "b", "plan": None, "error": "RateLimitError"},
            ]}), encoding="utf-8")
            self.assertEqual(list(ep.load_previous_ok(str(path), "queries")), ["a"])
        self.assertEqual(ep.load_previous_ok(None, "queries"), {})


if __name__ == "__main__":
    unittest.main()


class DecisionsModeTest(unittest.TestCase):
    def test_path_summary_counts_paths_and_ignores_rows_without_trace_or_plan(self):
        rows = [
            {"plan": {"action": "retrieve"}, "trace": {"path": "decisions"}, "latency_s": 0.2},
            {"plan": {"action": "retrieve"}, "trace": {"path": "decisions"}, "latency_s": 0.4},
            {"plan": {"action": "retrieve"}, "trace": {"path": "generative"}, "latency_s": 2.0},
            {"plan": None, "trace": {"path": "generative"}, "latency_s": 9.0, "error": "X"},
            {"plan": {"action": "retrieve"}, "latency_s": 1.0},
        ]
        summary = ep.path_summary(rows)
        self.assertEqual({k: v["n"] for k, v in summary.items()}, {"decisions": 2, "generative": 1})

    def test_decision_thresholds_keep_only_given_options(self):
        from types import SimpleNamespace as NS

        args = NS(th_no=0.9, th_global=None, th_depends=0.1, th_compound=None)
        self.assertEqual(ep.decision_thresholds(args), {"no_retrieval_min": 0.9, "generate_if_depends": 0.1})

    def test_meta_records_thresholds_and_model(self):
        import os
        from unittest import mock

        env = {"LLM_MODEL": "m", "LLM_BASE_URL": "https://api.example.com/v1", "DECISIONS_MODEL": "dm"}
        with mock.patch.dict(os.environ, env), mock.patch.object(ep, "load_env_file", lambda: None):
            meta = ep.run_meta("decisions", {"no_retrieval_min": 0.9})
        self.assertEqual(meta["planner"], "decisions-hybrid")
        self.assertEqual(meta["decisions_model"], "dm")
        self.assertEqual(meta["thresholds"]["no_retrieval_min"], 0.9)
        self.assertIn("global_min", meta["thresholds"])

    def test_run_plans_stores_trace_next_to_plan(self):
        import asyncio

        from app.planner import Plan, PlanQuery

        class P:
            async def plan(self, question, history):
                return Plan("retrieve", [PlanQuery("q1", question, "local", 5)], "r", trace={"path": "decisions", "p_depends": 0.01})

        out = asyncio.run(ep.run_plans(P(), [{"key": "k1", "text": "질문", "history": []}], 1))
        self.assertEqual(out[0]["trace"]["path"], "decisions")
        self.assertNotIn("trace", out[0]["plan"])  # 계획 자체(서버 응답 형식)에는 섞이지 않는다
