"""answer_judge.py 단위 테스트(가짜 채점 결과, LLM·네트워크 없음). `python3 -m unittest test_answer_judge -v`"""
import json
import tempfile
import unittest
from pathlib import Path

import answer_judge as J


class ExtractTest(unittest.TestCase):
    def test_code_fence_prose_and_two_arrays(self):
        text = '설명입니다.\n```json\n[{"id":"G001.1","points":[1],"unsupported":0}]\n```\n그리고 [참고] 문구\n[{"id":"G001.2","points":[0]}, {"x":1}]'
        ids = [o["id"] for o in J.extract_json_objects(text)]
        self.assertEqual(ids, ["G001.1", "G001.2"])

    def test_broken_json_is_skipped_without_crash(self):
        self.assertEqual(J.extract_json_objects('[{"id": "a", '), [])


class ValidateTest(unittest.TestCase):
    def good(self, **kw):
        o = {"id": "G1.1", "points": [1, 0], "unsupported": 0, "misattribution": 0, "states_insufficient": False}
        o.update(kw)
        return o

    def test_good(self):
        self.assertEqual(J.validate(self.good(), 2), [])

    def test_errors(self):
        self.assertTrue(J.validate(self.good(points=[1]), 2))             # 길이
        self.assertTrue(J.validate(self.good(points=[1, 2]), 2))          # 값
        self.assertTrue(J.validate(self.good(unsupported=-1), 2))
        self.assertTrue(J.validate(self.good(unsupported=True), 2))       # bool은 정수로 안 받는다
        self.assertTrue(J.validate(self.good(misattribution=2), 2))
        self.assertTrue(J.validate(self.good(states_insufficient=1), 2))


class ReadGradedTest(unittest.TestCase):
    def test_reports_unknown_invalid_and_duplicate(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "o.json"
            p.write_text('[{"id":"A","points":[1],"unsupported":0,"misattribution":0,"states_insufficient":false},'
                         '{"id":"A","points":[0],"unsupported":1,"misattribution":0,"states_insufficient":false},'
                         '{"id":"B","points":[1,1],"unsupported":0,"misattribution":0,"states_insufficient":false},'
                         '{"id":"Z","points":[1],"unsupported":0,"misattribution":0,"states_insufficient":false}]', encoding="utf-8")
            graded, problems = J.read_graded([p], {"A": 1, "B": 1})
        self.assertEqual(graded["A"]["unsupported"], 1)            # 마지막 값
        self.assertNotIn("B", graded)
        self.assertTrue(any("모르는 id Z" in x for x in problems))
        self.assertTrue(any("B points 길이" in x for x in problems))
        self.assertTrue(any("2번 나옴" in x for x in problems))


class AgreementTest(unittest.TestCase):
    def g(self, pts, u, x, s):
        return {"points": pts, "unsupported": u, "misattribution": x, "states_insufficient": s}

    def test_agreement_and_kappa(self):
        g1 = {"a": self.g([1, 1], 0, 0, False), "b": self.g([0, 1], 2, 1, True)}
        g2 = {"c": self.g([1, 1], 0, 0, False), "d": self.g([0, 0], 1, 1, True)}
        r = J.agreement(g1, g2, [("a", "c"), ("b", "d")])
        self.assertEqual((r["n_answers"], r["n_points"]), (2, 4))
        self.assertAlmostEqual(r["P_agree"], 0.75)
        self.assertEqual(r["X_agree"], 1.0)
        self.assertEqual(r["S_agree"], 1.0)
        self.assertAlmostEqual(r["U_exact"], 0.5)
        self.assertAlmostEqual(r["U_mad"], 0.5)

    def test_kappa_edge(self):
        self.assertEqual(J.cohen_kappa([1, 1], [1, 1]), None)        # 우연 일치 1이면 정의 안 됨
        self.assertAlmostEqual(J.cohen_kappa([1, 0, 1, 0], [1, 0, 1, 0]), 1.0)
        self.assertAlmostEqual(J.cohen_kappa([1, 0, 1, 0], [0, 1, 0, 1]), -1.0)


class RetryTest(unittest.TestCase):
    def test_only_missing_answers_in_same_ids(self):
        payload = {"question": "질문?", "evidence": [{"paperId": "ZSR"}]}
        items = {"items": [{"id": "Z-S1-1", "stratum": "S1", "payload": payload}]}
        runs = [{"hash": "h1", "rep": r, "content": f"답{r}"} for r in (1, 2, 3)]
        key = {"instructions_sha": J.INSTRUCTIONS_SHA, "groups": {"G001": {"hash": "h1", "id": "Z-S1-1", "answers": {"G001.1": 3, "G001.2": 1, "G001.3": 2}}}}
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "key.json").write_text(json.dumps(key), encoding="utf-8")
            (d / "judged.json").write_text(json.dumps({"graded": {"G001.1": {}, "G001.3": {}}}), encoding="utf-8")
            (d / "in.json").write_text(json.dumps(items), encoding="utf-8")
            (d / "runs.jsonl").write_text("\n".join(json.dumps(r) for r in runs), encoding="utf-8")
            saved = (J.JUDGE, J.INPUTS, J.RUNS, J.payload_hash, J.load_points, J.evidence_text)
            try:
                J.JUDGE, J.INPUTS, J.RUNS = d, d / "in.json", d / "runs.jsonl"
                J.payload_hash = lambda pl: "h1"
                J.load_points = lambda: {"Z-S1-1": {"points": ["요점 하나"]}}
                J.evidence_text = lambda pl: "근거본문"
                ns = type("A", (), {"groups_per_batch": 8})()
                self.assertEqual(J.cmd_retry(ns), 0)
            finally:
                J.JUDGE, J.INPUTS, J.RUNS, J.payload_hash, J.load_points, J.evidence_text = saved
            text = (d / "retry" / "retry_01.txt").read_text(encoding="utf-8")
        self.assertIn("[답변 G001.2]", text)
        self.assertNotIn("[답변 G001.1]", text)       # 이미 채점된 답변은 다시 보내지 않는다
        self.assertNotIn("[답변 G001.3]", text)
        self.assertIn(J.INSTRUCTIONS, text)            # 지시문 동일
        self.assertIn("답1", text)                     # G001.2 는 rep 1


class PointRecallTest(unittest.TestCase):
    def test_point_recall(self):
        self.assertEqual(J.point_recall([1, 0, 1, 1]), 0.75)


if __name__ == "__main__":
    unittest.main()
