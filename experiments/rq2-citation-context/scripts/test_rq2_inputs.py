"""RQ2 입력 생성기(rq2_inputs.mjs, rq2_c_retrieval.mjs 결과 형식) 검증. LLM·네트워크 없음.

실행: cd experiments/rq2-citation-context && node scripts/rq2_inputs.mjs && python3 -m unittest test_rq2_inputs -v
(.work/rq2_inputs.json, .work/rq2_c_results.json, .work/parsed가 있어야 한다.)
"""
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE.parents[1] / "server"))
from app.schemas import ChatRequest  # noqa: E402

Q = json.loads((HERE / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]
INP = json.loads((HERE / ".work" / "rq2_inputs.json").read_text(encoding="utf-8"))
CRES = json.loads((HERE / ".work" / "rq2_c_results_ctx.json").read_text(encoding="utf-8"))
CRES_ALL = {m: json.loads((HERE / ".work" / n).read_text(encoding="utf-8")) for m, n in [("orig", "rq2_c_results.json"), ("ctx", "rq2_c_results_ctx.json"), ("qctx", "rq2_c_results_qctx.json")]}
PMAP = {p["key"]: p["arxivId"] for p in json.loads((COMMON / "data" / "corpus.json").read_text(encoding="utf-8"))["papers"]}
BY = {it["key"]: it for it in INP["items"]}


def ev_keys(it):
    return [e["paperId"] + ":" + e["chunkId"] for e in it["payload"]["evidence"]]


class Rq2Inputs(unittest.TestCase):
    def test_all_items_pass_server_schema(self):
        for it in INP["items"]:
            ChatRequest.model_validate(it["payload"])

    def test_counts_and_keys(self):
        self.assertEqual(len(INP["items"]), len(Q) * 5)
        for q in Q:
            for c in ("A0", "A", "B", "C", "CO"):
                self.assertIn(f"{q['id']}|{c}", BY)

    def test_paper_ids_are_arxiv(self):
        ids = set(PMAP.values())
        for it in INP["items"]:
            for e in it["payload"]["evidence"]:
                self.assertIn(e["paperId"], ids)
            for r in it["payload"]["references"]:
                self.assertIn(r["paperId"], ids)

    def test_a0_has_no_bibliographic_block_and_same_text_as_a(self):
        for q in Q:
            a0, a = BY[f"{q['id']}|A0"], BY[f"{q['id']}|A"]
            self.assertEqual(a0["payload"]["references"], [])
            self.assertTrue(all(e["referenceIds"] == [] for e in a0["payload"]["evidence"]))
            self.assertEqual([e["text"] for e in a0["payload"]["evidence"]], [e["text"] for e in a["payload"]["evidence"]])
            self.assertEqual(a["payload"]["question"], a0["payload"]["question"])

    def test_a_uses_oracle_current_chunk_only(self):
        for q in Q:
            want = [f"{PMAP[q['citing']]}:{c}" for c in q["gold_current"]]
            self.assertEqual(ev_keys(BY[f"{q['id']}|A"]), want)

    def test_b_adds_only_cited_abstract_chunks(self):
        for q in Q:
            a, b = BY[f"{q['id']}|A"], BY[f"{q['id']}|B"]
            extra = ev_keys(b)[len(ev_keys(a)):]
            self.assertEqual(ev_keys(b)[: len(ev_keys(a))], ev_keys(a))
            self.assertTrue(extra)
            for k in extra:
                p, cid = k.split(":", 1)
                self.assertEqual(p, PMAP[q["cited"]])
                self.assertTrue(cid.startswith("abstract"), k)

    def test_c_adds_top5_from_retrieval_result_in_order(self):
        rows = {r["id"]: r for r in CRES["rows"]}
        self.assertEqual(CRES["meta"]["k"], 5)
        for q in Q:
            a, c = BY[f"{q['id']}|A"], BY[f"{q['id']}|C"]
            extra = ev_keys(c)[len(ev_keys(a)):]
            want = [PMAP[q["cited"]] + ":" + t.split(":", 1)[1] for t in rows[q["id"]]["top"]]
            self.assertEqual(extra, want)

    def test_c_uses_ctx_mode_results(self):
        self.assertEqual(INP["meta"]["cMode"], "ctx")
        self.assertEqual(CRES["meta"]["mode"], "ctx")

    def test_co_adds_exactly_gold_cited_chunks(self):
        for q in Q:
            a, co = BY[f"{q['id']}|A"], BY[f"{q['id']}|CO"]
            extra = ev_keys(co)[len(ev_keys(a)):]
            self.assertEqual(ev_keys(co)[: len(ev_keys(a))], ev_keys(a))
            self.assertEqual(extra, [f"{PMAP[q['cited']]}:{c}" for c in q["gold_cited"]])

    def test_c_retrieval_rows_cover_questions_and_hit_flags_consistent(self):
        for mode, res in CRES_ALL.items():
            self.assertEqual(res["meta"]["mode"], mode)
            self.assertEqual({r["id"] for r in res["rows"]}, {q["id"] for q in Q})
            for r in res["rows"]:
                self.assertEqual(r["hitAll"], r["found"] == r["total"])
                self.assertEqual(r["hitAny"], r["found"] > 0)
                self.assertEqual(r["found"], sum(g in r["top"] for g in r["gold"]))

    def test_evidence_limits_respected(self):
        for it in INP["items"]:
            self.assertLessEqual(len(it["payload"]["evidence"]), 10)


class Rq2Prepare(unittest.TestCase):
    def setUp(self):
        import rq2_prepare as P
        self.P = P
        self.out = P.build(INP, "p0")

    def test_items_have_fields_the_runner_needs(self):
        for it in self.out["items"]:
            for k in ("key", "id", "trail", "stratum", "cond", "payload"):
                self.assertIn(k, it)

    def test_shared_payloads_are_identical_conditions_of_same_question(self):
        for keys in self.out["meta"]["shared"]:
            self.assertEqual(len({k.split("|")[0] for k in keys}), 1)
        self.assertIn(["R08|B", "R08|CO"], self.out["meta"]["shared"])

    def test_unique_count_matches_runner_dedup(self):
        self.assertEqual(self.out["meta"]["uniqueInputs"], len(self.out["items"]) - sum(len(s) - 1 for s in self.out["meta"]["shared"]))


if __name__ == "__main__":
    unittest.main()
