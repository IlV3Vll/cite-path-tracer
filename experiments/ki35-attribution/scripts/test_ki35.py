"""KI-35 도구(prompt_variants, ki35_inputs, ki35_compare, --no-sample, ANSWER_WORK) 단위 테스트. LLM·네트워크 없음.

실행: cd experiments/ki35-attribution && python3 -m unittest test_ki35 -v
"""
import json
import os
import random
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))

import ki35_compare as K  # noqa: E402
import ki35_inputs as I  # noqa: E402
import prompt_variants as PV  # noqa: E402
from app.prompt import format_evidence  # noqa: E402
from app.schemas import ChatRequest  # noqa: E402
from answer_score import map_gold_papers  # noqa: E402


def request(refs=True) -> ChatRequest:
    payload = {
        "conversationId": "test-0001", "question": "질문",
        "evidence": [
            {"evidenceId": "T1E1", "paperId": "2201.11903", "chunkId": "S1_p0", "sectionHeading": "도입", "text": "본문 하나", "referenceIds": ["r1"] if refs else []},
            {"evidenceId": "T1E2", "paperId": "2203.11171", "chunkId": "S2_p0", "text": "본문 둘", "referenceIds": []},
            {"evidenceId": "T1E3", "paperId": "2201.11903", "chunkId": "S3_p0", "text": "본문 셋", "referenceIds": []},
        ],
        "references": [{"paperId": "2201.11903", "refKey": "r1", "label": "A et al. (2020)", "title": "Some Title", "authors": ["A"], "year": None}] if refs else [],
    }
    return ChatRequest.model_validate(payload)


class VariantTest(unittest.TestCase):
    def test_v1_keeps_every_p0_block_and_evidence_ids(self):
        req = request()
        p0 = format_evidence(req)
        v1 = PV.format_evidence_v1(req)
        for e in req.evidence:
            self.assertIn(PV._block(e, req), v1)
        # P0 형식의 각 근거 블록이 V1에 글자 그대로 들어 있다
        for block in p0.split("\n\n"):
            if block.startswith("[근거 "):
                self.assertIn(block.split("\n본문:")[0], v1)
        ids = [e.evidenceId for e in req.evidence]
        self.assertEqual(PV.build_v1(req, []).evidence_ids, ids)
        self.assertEqual(PV.VARIANTS["p0"](req, []).evidence_ids, ids)

    def test_v1_groups_by_paper_in_first_seen_order(self):
        v1 = PV.format_evidence_v1(request())
        self.assertLess(v1.index("## 논문 2201.11903 (근거 T1E1, T1E3)"), v1.index("## 논문 2203.11171 (근거 T1E2)"))
        self.assertEqual(v1.count("## 논문 "), 2)

    def test_only_rule6_differs_in_system_prompt(self):
        self.assertNotEqual(PV.V1_SYSTEM, PV.P0_SYSTEM)
        self.assertEqual(PV.V1_SYSTEM.replace(PV._V1_RULE6, PV._P0_RULE6), PV.P0_SYSTEM)

    def test_prompt_sha_stable_and_distinct(self):
        self.assertEqual(PV.prompt_sha("p0"), PV.prompt_sha("p0"))
        self.assertNotEqual(PV.prompt_sha("p0"), PV.prompt_sha("v1"))
        self.assertEqual(PV.prompt_sha("p0"), "dd5c2f046a5d")
        self.assertEqual(PV.prompt_sha("v1"), "3071d791e50b")


class RelabelTest(unittest.TestCase):
    def test_relabel_and_multi_paper(self):
        pm = {"core": "2201.11903", "sc": "2203.11171"}
        payload = {"conversationId": "test-0001", "question": "q",
                   "evidence": [{"evidenceId": "T1E1", "paperId": "core", "chunkId": "c", "text": "x", "referenceIds": ["r1"]},
                                {"evidenceId": "T1E2", "paperId": "sc", "chunkId": "d", "text": "y", "referenceIds": []}],
                   "references": [{"paperId": "core", "refKey": "r1", "label": "A (2020)", "title": "T", "authors": [], "year": None}]}
        self.assertTrue(I.is_multi_paper(payload))
        out = I.relabel(payload, pm)
        self.assertEqual([e["paperId"] for e in out["evidence"]], ["2201.11903", "2203.11171"])
        self.assertEqual(out["references"][0]["paperId"], "2201.11903")
        self.assertEqual(payload["evidence"][0]["paperId"], "core")  # 원본은 그대로
        ChatRequest.model_validate(out)
        single = {**payload, "evidence": payload["evidence"][:1]}
        self.assertFalse(I.is_multi_paper(single))

    def test_gold_paper_mapping(self):
        qs = {"q": {"id": "q", "gold": [{"paper": "core", "chunk": "c"}], "gold_alt": [], "gold_groups": [[{"paper": "sc", "chunk": "d"}]]}}
        out = map_gold_papers(qs, {"core": "2201.11903", "sc": "2203.11171"})
        self.assertEqual(out["q"]["gold"][0]["paper"], "2201.11903")
        self.assertEqual(out["q"]["gold_groups"][0][0]["paper"], "2203.11171")
        self.assertEqual(qs["q"]["gold"][0]["paper"], "core")
        self.assertIs(map_gold_papers(qs, None), qs)


def fake_variant(answers_by_hash: dict[str, list[dict]], stratum="S1") -> dict:
    items = {}
    for h, answers in answers_by_hash.items():
        items[h] = {"id": h, "stratum": stratum, "payload": {"question": "q"}, "answers": {i: a for i, a in enumerate(answers)}}
    return {"items": items, "instructions_sha": "x"}


def ans(P=1.0, U=0, X=0, over=0, D2=1.0):
    return {"aid": "G", "content": "답", "P": P, "U": U, "X": X, "S": 0, "over_refuse": over, "D1": 1.0, "D2": D2}


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.p0 = fake_variant({f"h{i}": [ans(X=1 if i < 3 else 0)] * 3 for i in range(6)})
        self.v1 = fake_variant({f"h{i}": [ans(X=0)] * 3 for i in range(6)})
        self.v = {"p0": self.p0, "v1": self.v1}

    def test_complete_hashes_requires_three_reps_in_both(self):
        self.v1["items"]["h5"]["answers"].pop(2)
        self.assertEqual(K.complete_hashes(self.v), [f"h{i}" for i in range(5)])

    def test_decide_adopts_when_x_drops_and_nothing_worsens(self):
        r = K.decide(self.v, K.complete_hashes(self.v))
        self.assertTrue(all(ok for _, ok, _ in r), r)

    def test_decide_rejects_on_p_drop_u_rise_and_refusal_rise(self):
        v1 = fake_variant({f"h{i}": [ans(P=0.5, U=1, over=1)] * 3 for i in range(6)})
        r = K.decide({"p0": self.p0, "v1": v1}, K.complete_hashes({"p0": self.p0, "v1": v1}))
        self.assertTrue(r[0][1])
        self.assertFalse(r[1][1])
        self.assertFalse(r[2][1])
        self.assertFalse(r[3][1])

    def test_decide_uses_confirmed_x_counts_when_given(self):
        r = K.decide(self.v, K.complete_hashes(self.v), {"p0": 2, "v1": 2})
        self.assertFalse(r[0][1])

    def test_paired_counts(self):
        v1 = fake_variant({f"h{i}": [ans(P=0.5 if i == 0 else 1.0)] * 3 for i in range(6)})
        self.assertEqual(K.paired({"p0": self.p0, "v1": v1}, [f"h{i}" for i in range(6)], "P"), (0, 1, 5))

    def test_xcheck_pool_blinds_and_includes_all_flagged(self):
        pool = K.xcheck_pool(self.v, K.complete_hashes(self.v), random.Random(1))
        flagged = [r for r in pool if r["gemini_X"]]
        self.assertEqual(len(flagged), 9)  # P0의 X=1 입력 3개 × 반복 3
        self.assertEqual(len({r["check_id"] for r in pool}), len(pool))
        self.assertEqual(len(pool), 9 + min(K.N_X0_SAMPLE, 6 * 3 * 2 - 9))
        # 같은 시드면 같은 묶음
        again = K.xcheck_pool(self.v, K.complete_hashes(self.v), random.Random(1))
        self.assertEqual([(r["variant"], r["hash"], r["rep"]) for r in pool], [(r["variant"], r["hash"], r["rep"]) for r in again])


class NoSampleAndWorkDirTest(unittest.TestCase):
    def test_e3_work_env_changes_work_dir(self):
        env = {**os.environ, "ANSWER_WORK": "ki35-attribution/.work/ki35/p0"}
        out = subprocess.run([sys.executable, "-c", "import answer_run as a; print(a.WORK)"], cwd=COMMON / "scripts", env=env, capture_output=True, text=True, check=True).stdout.strip()
        self.assertTrue(out.endswith(".work/ki35/p0"), out)

    @unittest.skipUnless((HERE / ".work/ki35/p0/answer_inputs.json").exists(), "ki35_inputs.py를 먼저 실행해야 한다")
    def test_no_sample_packets_write_key_without_sample(self):
        # 가짜 생성 결과(내용 한 줄)로 packets를 만들어 key.json에 표본이 비어 있는지 본다.
        import shutil
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            work = Path(d)
            shutil.copy(HERE / ".work/ki35/p0/answer_inputs.json", work / "answer_inputs.json")
            data = json.loads((work / "answer_inputs.json").read_text(encoding="utf-8"))
            import answer_run
            lines = []
            for it in data["items"]:
                h = answer_run.payload_hash(it["payload"])
                for rep in range(3):
                    lines.append(json.dumps({"hash": h, "rep": rep, "id": it["id"], "stratum": it["stratum"], "uses": [], "content": "답변 [T1E1]", "inputs_sha": "t"}, ensure_ascii=False))
            (work / "answer_runs.jsonl").write_text("\n".join(lines), encoding="utf-8")
            env = {**os.environ, "ANSWER_WORK": str(work)}
            subprocess.run([sys.executable, "answer_judge.py", "packets", "--no-sample"], cwd=COMMON / "scripts", env=env, capture_output=True, text=True, check=True)
            key = json.loads((work / "judge" / "key.json").read_text(encoding="utf-8"))
            self.assertEqual(key["sample"], [])
            self.assertTrue(key["groups"])


if __name__ == "__main__":
    unittest.main()
