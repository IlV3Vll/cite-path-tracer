"""rq2_judge.py 흐름 시험: 실제 RQ2 입력·생성 결과(.work/rq2/p0)를 임시 폴더에 복사하고 가짜 Gemini 응답으로
packets → parse → retry → report → xcheck를 끝까지 돌린다. 입력이 없으면 건너뛴다(.work는 저장소에 없다).
실제 제공자는 호출하지 않는다."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
E3 = HERE.parent / "e3-relation"  # 공용 도구·데이터(.work, corpus.json, answer_*.py)는 e3-relation에 있다
SRC = E3 / ".work" / "rq2" / "p0"
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(E3 / "scripts"))


@unittest.skipUnless((SRC / "answer_inputs.json").exists() and (SRC / "answer_runs.jsonl").exists(), "RQ2 입력·생성 결과가 없다")
class RQ2JudgeFlow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        for n in ("answer_inputs.json", "answer_runs.jsonl"):
            shutil.copy(SRC / n, cls.tmp / n)
        cls.env = {**os.environ, "E3_WORK": str(cls.tmp)}
        cls.judge = cls.tmp / "judge"

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def run_cmd(self, *args):
        r = subprocess.run([sys.executable, "rq2_judge.py", *args], cwd=HERE / "scripts", env=self.env, capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr

    def test_flow(self):
        from answer_run import parse_citations
        from answer_judge import INSTRUCTIONS_SHA
        from rq2_cc_instructions import CC_INSTRUCTIONS_SHA

        rc, out = self.run_cmd("packets")
        self.assertEqual(rc, 0, out)
        self.assertIn(INSTRUCTIONS_SHA, out)
        self.assertIn(CC_INSTRUCTIONS_SHA, out)
        main_batches = sorted(self.judge.glob("batch_*.txt"))
        cc_batches = sorted(self.judge.glob("cc_batch_*.txt"))
        self.assertEqual((len(main_batches), len(cc_batches)), (8, 8))
        text = main_batches[0].read_text(encoding="utf-8")
        self.assertIn("[질문이 가리키는 현재 논문]", text)
        self.assertIn("[필수 요점]", text)
        cct = cc_batches[0].read_text(encoding="utf-8")
        self.assertIn("[질문이 가리키는 현재 논문]", cct)
        self.assertNotIn("[필수 요점]", cct)
        # 조건 이름과 반복 번호는 묶음에 드러나지 않는다
        for cond in ("조건", "A0", "oracle"):
            self.assertNotIn(f"cond={cond}", text)
        key = json.loads((self.judge / "key.json").read_text(encoding="utf-8"))
        self.assertEqual(len(key["groups"]), 59)
        self.assertEqual(len(key["sample"]), 15)
        self.assertEqual(sum(1 for s in key["sample"] if s["cc"]), 10)
        self.assertEqual({s["cond"] for s in key["sample"]}, {"A0", "A", "B", "C", "CO"})

        # 가짜 Gemini: 모든 요점 1, X는 첫 답변만 1, CC는 모두 ok. 한 답변(G002.2)은 일부러 뺀다.
        qs = {q["id"]: q for q in json.loads((HERE / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]}
        runs = {}
        for l in (self.tmp / "answer_runs.jsonl").read_text(encoding="utf-8").splitlines():
            r = json.loads(l)
            runs[(r["hash"], r["rep"])] = r
        main, cc = [], []
        for gid, g in key["groups"].items():
            for a, rep in g["answers"].items():
                n = len(qs[g["id"]]["points"])
                refs = list(dict.fromkeys(parse_citations(runs[(g["hash"], rep)]["content"])[0]))
                if a != "002.2":
                    main.append({"id": f"G{a}", "points": [1] * n, "unsupported": 0, "misattribution": int(a == "001.1"), "unsupported_quotes": [], "states_insufficient": False})
                cc.append({"id": f"C{a}", "citations": [{"ref": r_, "ok": 1} for r_ in refs]})
        out_dir = self.judge / "out"
        out_dir.mkdir(exist_ok=True)
        (out_dir / "batch_01.json").write_text(json.dumps(main), encoding="utf-8")
        (out_dir / "cc_batch_01.json").write_text("```json\n" + json.dumps(cc) + "\n```", encoding="utf-8")
        rc, out = self.run_cmd("parse")
        self.assertEqual(rc, 0, out)
        self.assertIn("P·U·X 주 채점: 176/177", out)
        self.assertIn("CC 주 채점: 177/177", out)

        rc, out = self.run_cmd("retry")
        self.assertEqual(rc, 0, out)
        retry = (self.judge / "retry" / "retry_01.txt").read_text(encoding="utf-8")
        self.assertIn("G002.2", retry)
        (out_dir / "retry_01.json").write_text(json.dumps([{"id": "G002.2", "points": [1] * len(qs[key["groups"]["002"]["id"]]["points"]), "unsupported": 1, "misattribution": 0, "unsupported_quotes": ["x"], "states_insufficient": True}]), encoding="utf-8")

        # 잘못된 CC 응답(지어낸 ref)은 문제로 보고된다
        bad = [dict(cc[0], citations=cc[0]["citations"] + [{"ref": "T9E9", "ok": 1}])]
        (out_dir / "cc_batch_02.json").write_text(json.dumps(bad), encoding="utf-8")
        rc, out = self.run_cmd("parse")
        self.assertEqual(rc, 1, out)
        self.assertIn("ref 불일치", out)
        (out_dir / "cc_batch_02.json").unlink()

        # 사용자 채점: 템플릿을 모두 1/0으로 채운다
        t = json.loads((self.judge / "user_grades_template.json").read_text(encoding="utf-8"))
        for o in t:
            o.update(points=[1] * len(o["points"]), unsupported=0, misattribution=0, states_insufficient=False)
        t[0]["states_insufficient"] = 0     # 0/1도 받아들인다
        (self.judge / "user_grades.json").write_text(json.dumps(t), encoding="utf-8")
        tc = json.loads((self.judge / "user_cc_grades_template.json").read_text(encoding="utf-8"))
        for o in tc:
            for c in o["citations"]:
                c["ok"] = 1
        (self.judge / "user_cc_grades.json").write_text(json.dumps(tc), encoding="utf-8")
        rc, out = self.run_cmd("parse")
        self.assertEqual(rc, 0, out)
        self.assertIn("P·U·X 주 채점: 177/177", out)
        self.assertIn("사용자 CC: 10/10", out)

        rc, out = self.run_cmd("report")
        self.assertEqual(rc, 0, out)
        if os.environ.get("RQ2_TEST_VERBOSE"):
            print(out)
        for s in ("## 1. 결정적 점수", "## 2. 조건별 점수", "## 3. 보조 부분집합", "## 4. 쌍 비교", "채점자 일치", "R08 제외"):
            self.assertIn(s, out)
        self.assertIn("채점된 답변: P·U·X 177/177, CC 177/177", out)

        rc, out = self.run_cmd("xcheck")
        self.assertEqual(rc, 0, out)
        self.assertIn("Gemini X=1 1개", out)
        xc = (self.judge / "xcheck.md").read_text(encoding="utf-8")
        self.assertIn("[질문이 가리키는 현재 논문]", xc)
        self.assertEqual(xc.count("### 항목 K"), 16)

    def test_det_score_cited_gold(self):
        from rq2_judge import det_score
        q = {"citing": "ZSR", "cited": "SC", "gold_current": ["A4_p0"], "gold_cited": ["S2_p1"]}
        payload = {"evidence": [{"evidenceId": "T1E1", "paperId": "2205.11916", "chunkId": "A4_p0"},
                                {"evidenceId": "T1E2", "paperId": "2203.11171", "chunkId": "S2_p1"}]}
        pmap = {"ZSR": "2205.11916", "SC": "2203.11171"}
        s = det_score("가 [T1E1] 나 [근거 T1E2, T1E9]", payload, q, pmap)
        self.assertEqual((s["D2cur"], s["D2cit"], s["n_cited"], s["n_invalid"]), (1.0, 1.0, 3, 1))
        s = det_score("가 [T1E1]", payload, q, pmap)
        self.assertEqual((s["D2cit"], s["cit_in_evidence"]), (0.0, True))
        s = det_score("가 [T1E1]", {"evidence": payload["evidence"][:1]}, q, pmap)
        self.assertIsNone(s["D2cit"])


if __name__ == "__main__":
    unittest.main()
