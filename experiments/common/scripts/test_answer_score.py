"""answer_score.py 단위 테스트(가짜 답변, LLM·네트워크 없음). `python3 -m unittest test_answer_score -v`"""
import unittest

import answer_score as S

PAYLOAD = {"evidence": [
    {"evidenceId": "T1E1", "paperId": "ZSR", "chunkId": "c1"},
    {"evidenceId": "T1E2", "paperId": "CoT", "chunkId": "c2"},
    {"evidenceId": "T1E3", "paperId": "ZSR", "chunkId": "c9"},
]}
ANY = [{"ZSR:c1", "ZSR:c8"}]                 # 하나만 인용하면 충족
TWO = [{"ZSR:c1"}, {"CoT:c2"}]               # S4: 두 그룹 모두 필요


class ScoreAnswerTest(unittest.TestCase):
    def test_standard_and_nonstandard_forms(self):
        s = S.score_answer("가 [T1E1] 나 [근거 T1E3]", PAYLOAD, ANY)
        self.assertEqual((s["D1"], s["D2"], s["D3"], s["F"]), (1.0, 1.0, 0.0, 0.0))
        self.assertEqual(s["n_cited"], 2)

    def test_invalid_id_lowers_d1_and_is_not_counted_for_gold(self):
        s = S.score_answer("[T1E1] [T1E9]", PAYLOAD, ANY)
        self.assertEqual((s["D1"], s["n_invalid"]), (0.5, 1))
        self.assertEqual(S.score_answer("[T1E9]", PAYLOAD, ANY)["D2"], 0.0)

    def test_gold_not_in_evidence_gives_none_for_d2_and_zero_for_d2e(self):
        s = S.score_answer("[T1E3]", PAYLOAD, [{"SC:zz"}])
        self.assertIsNone(s["D2"])
        self.assertEqual(s["D2e"], 0.0)
        self.assertFalse(s["gold_in_evidence"])

    def test_no_citation(self):
        s = S.score_answer("근거가 없습니다. [1]", PAYLOAD, ANY)
        self.assertEqual(s["D3"], 1.0)
        self.assertIsNone(s["D1"])
        self.assertIsNone(s["F"])
        self.assertEqual(s["D2"], 0.0)       # Gold는 근거에 있는데 인용하지 않았다

    def test_two_groups_need_both(self):
        self.assertEqual(S.score_answer("[T1E1]", PAYLOAD, TWO)["D2"], 0.0)
        self.assertEqual(S.score_answer("[T1E1][T1E2]", PAYLOAD, TWO)["D2"], 1.0)

    def test_s5_without_gold_is_not_computed(self):
        s = S.score_answer("[T1E1]", PAYLOAD, [])
        self.assertIsNone(s["D2"])
        self.assertEqual(s["D2e"], 0.0)


class GoldGroupsTest(unittest.TestCase):
    def test_any_all_groups_and_none(self):
        g = lambda *ids: [{"paper": p, "chunkId": c} for p, c in ids]  # noqa: E731
        self.assertEqual(S.gold_groups({"gold_rule": "any", "gold": g(("A", "1"), ("B", "2")), "gold_alt": g(("C", "3"))}),
                         [{"A:1", "B:2", "C:3"}])
        self.assertEqual(S.gold_groups({"gold_rule": "all", "gold": g(("A", "1"), ("B", "2"))}), [{"A:1"}, {"B:2"}])
        self.assertEqual(S.gold_groups({"gold_rule": "all", "gold": g(("A", "1")), "gold_groups": [g(("A", "1")), g(("B", "2"))]}),
                         [{"A:1"}, {"B:2"}])
        self.assertEqual(S.gold_groups({"gold_rule": "none", "gold": []}), [])


class SignTestTest(unittest.TestCase):
    def test_exact_values(self):
        self.assertAlmostEqual(S.sign_test(6, 0), 0.03125)
        self.assertAlmostEqual(S.sign_test(5, 0), 0.0625)
        self.assertAlmostEqual(S.sign_test(3, 3), 1.0)
        self.assertEqual(S.sign_test(0, 0), 1.0)


class PairedTest(unittest.TestCase):
    def row(self, qid, cond, d2e, gold=True):
        return {"id": qid, "stratum": "S1", "trail": "D0", "cond": cond, "gold_in_evidence": gold,
                "reps": {1: {"D2e": d2e, "D2": d2e if gold else None}, 2: {"D2e": d2e, "D2": d2e if gold else None}}}

    def test_won_lost_tie_and_both_gold_filter(self):
        rows = [self.row("q1", "A", 0.0), self.row("q1", "B", 1.0),
                self.row("q2", "A", 1.0), self.row("q2", "B", 0.0),
                self.row("q3", "A", 1.0), self.row("q3", "B", 1.0),
                self.row("q4", "A", 0.0, gold=False), self.row("q4", "B", 1.0)]
        self.assertEqual(S.paired(rows, "D2e")[("S1", "D0")], (2, 1, 1))
        self.assertEqual(S.paired(rows, "D2", require_both_gold=True)[("S1", "D0")], (1, 1, 1))


if __name__ == "__main__":
    unittest.main()
