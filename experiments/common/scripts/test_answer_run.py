"""answer_run.py·answer_smoke.py 테스트. 실제 제공자·키 없이 로컬 가짜 OpenAI 호환 서버로 확인한다.

실행: cd experiments/common/scripts && python3 -m unittest test_answer_run -v   (ANSWER_WORK의 answer_inputs.json 필요, 기본 e3-relation/.work)
"""
import argparse
import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent.parent  # common/(scripts/의 상위)
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import StreamingResponse  # noqa: E402

import answer_run  # noqa: E402
import answer_smoke  # noqa: E402
from app.generator import OpenAICompatibleGenerator  # noqa: E402
from tests.helpers import live_server  # noqa: E402


def provider(captured, finish="stop", content=("근거 ", "[T1E1]에 따르면"), reasoning_tokens=120):
    app = FastAPI()

    @app.post("/v1/chat/completions")
    async def completions(request: Request):
        captured.append(await request.json())

        def chunk(delta, fin=None, usage=None, choices=True):
            p = {"id": "x", "object": "chat.completion.chunk", "created": 0, "model": "gpt-6-luna-2026",
                 "choices": [{"index": 0, "delta": delta, "finish_reason": fin}] if choices else []}
            if usage:
                p["usage"] = usage
            return f"data: {json.dumps(p, ensure_ascii=False)}\n\n"

        async def body():
            for piece in content:
                yield chunk({"content": piece})
            yield chunk({}, fin=finish)
            yield chunk({}, usage={"prompt_tokens": 900, "completion_tokens": reasoning_tokens + 20,
                                   "completion_tokens_details": {"reasoning_tokens": reasoning_tokens}}, choices=False)
            yield "data: [DONE]\n\n"

        return StreamingResponse(body(), media_type="text/event-stream")

    return app


def make_gen(base, **kw):
    return OpenAICompatibleGenerator(model="gpt-6-luna", api_key="k", base_url=base + "/v1",
                                     token_param="max_completion_tokens", temperature_override=1, **kw)


class CaptureStreamTest(unittest.IsolatedAsyncioTestCase):
    async def test_records_finish_model_usage_and_sends_product_params(self):
        cap = []
        with live_server(provider(cap)) as base:
            rec = await answer_run.capture_stream(make_gen(base), [{"role": "user", "content": "q"}])
        self.assertEqual(rec["finish_reason"], "stop")
        self.assertEqual(rec["model"], "gpt-6-luna-2026")
        self.assertEqual(rec["content"], "근거 [T1E1]에 따르면")
        self.assertEqual((rec["prompt_tokens"], rec["completion_tokens"], rec["reasoning_tokens"]), (900, 140, 120))
        body = cap[0]
        self.assertTrue(body["stream"])
        self.assertEqual(body["max_completion_tokens"], 4096)
        self.assertEqual(body["temperature"], 1)
        self.assertNotIn("max_tokens", body)
        self.assertEqual(body["stream_options"], {"include_usage": True})

    async def test_length_truncation_is_recorded_not_hidden(self):
        with live_server(provider([], finish="length", content=(), reasoning_tokens=4096)) as base:
            rec = await answer_run.capture_stream(make_gen(base), [{"role": "user", "content": "q"}])
        self.assertEqual(rec["finish_reason"], "length")
        self.assertEqual(rec["content_chars"], 0)


class InputsTest(unittest.TestCase):
    def item(self, key, cond, trail, text):
        payload = {"conversationId": f"c-{key}", "question": "q", "evidence": [{"evidenceId": "T1E1", "paperId": "ZSR", "chunkId": "a", "text": text, "referenceIds": []}], "references": []}
        return {"key": key, "id": "Q1", "stratum": "S1", "trail": trail, "cond": cond, "payload": payload}

    def test_same_payload_is_generated_once_and_uses_are_kept(self):
        items = [self.item("Q1|D0|A", "A", "D0", "x"), self.item("Q1|D3|A", "A", "D3", "x"), self.item("Q1|D0|B", "B", "D0", "y")]
        u = answer_run.unique_inputs(items)
        self.assertEqual(len(u), 2)
        self.assertEqual({x["cond"] for x in u[0]["uses"]}, {"A"})
        self.assertEqual(len(u[0]["uses"]), 2)

    def test_hash_ignores_conversation_id(self):
        a = self.item("k1", "A", "D0", "x")["payload"]
        b = self.item("k2", "A", "D0", "x")["payload"]
        self.assertEqual(answer_run.payload_hash(a), answer_run.payload_hash(b))


class ParseCitationsTest(unittest.TestCase):
    def test_accepts_product_forms_and_ignores_other_brackets(self):
        text = "가 [T1E1] 나 [근거 T1E2] 다 [근거 T1E3, T1E4] 라 [T1E5][T1E6] 마 [1] [참고] [근거ID]"
        ids, nonstd = answer_run.parse_citations(text)
        self.assertEqual(ids, ["T1E1", "T1E2", "T1E3", "T1E4", "T1E5", "T1E6"])
        self.assertEqual(nonstd, 2)  # [근거 T1E2], [근거 T1E3, T1E4]

    def test_duplicates_are_kept_and_no_citation_gives_empty(self):
        self.assertEqual(answer_run.parse_citations("[T1E1] 또 [T1E1]")[0], ["T1E1", "T1E1"])
        self.assertEqual(answer_run.parse_citations("인용 없음 [1]"), ([], 0))


class RunOneTest(unittest.IsolatedAsyncioTestCase):
    async def test_run_one_extracts_cited_ids_and_marks_unknown_ones_in_smoke(self):
        data = json.loads(answer_run.INPUTS.read_text(encoding="utf-8"))
        entry = answer_run.unique_inputs(data["items"])[0]
        cap = []
        with live_server(provider(cap, content=("답 [T1E1] ", "[T1E9]"))) as base:
            rec = await answer_run.run_one(make_gen(base), entry, 1)
        self.assertIsNone(rec["error"])
        self.assertEqual(rec["cited_ids"], ["T1E1", "T1E9"])
        self.assertEqual(rec["hash"], entry["hash"])
        self.assertEqual(len(cap[0]["messages"]), 2)  # system + user(이력 없음)

    async def test_provider_error_is_recorded_after_retries(self):
        app = FastAPI()

        @app.post("/v1/chat/completions")
        async def completions(request: Request):
            from fastapi.responses import JSONResponse
            return JSONResponse({"error": {"message": "boom"}}, status_code=400)

        data = json.loads(answer_run.INPUTS.read_text(encoding="utf-8"))
        entry = answer_run.unique_inputs(data["items"])[0]
        with live_server(app) as base:
            rec = await answer_run.run_one(make_gen(base), entry, 1, retries=1)
        self.assertIn("boom", rec["error"])


class ResumeTest(unittest.TestCase):
    def test_load_done_skips_errors(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "runs.jsonl"
            p.write_text(json.dumps({"hash": "a", "rep": 1, "error": None}) + "\n" + json.dumps({"hash": "b", "rep": 1, "error": "x"}) + "\n", encoding="utf-8")
            self.assertEqual(answer_run.load_done(p), {("a", 1)})


class SmokeTest(unittest.IsolatedAsyncioTestCase):
    async def test_smoke_runs_end_to_end_against_fake_provider(self):
        cap = []
        out = answer_run.WORK / "smoke_out.json"
        with live_server(provider(cap, content=("답 [T1E1]",))) as base:
            env = {"GENERATOR": "openai", "LLM_API_KEY": "k", "LLM_MODEL": "gpt-6-luna", "LLM_BASE_URL": base + "/v1",
                   "LLM_TOKEN_PARAM": "max_completion_tokens", "LLM_TEMPERATURE": "1"}
            with mock.patch.dict(os.environ, env):
                code = await answer_smoke.main_async(argparse.Namespace(n=3, long=True))
        self.assertEqual(code, 0)
        self.assertEqual(len(cap), 3)
        res = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(len(res), 3)
        self.assertTrue(all(r["finish_reason"] == "stop" and not r["flags"] for r in res))
        self.assertEqual(len({r["stratum"] for r in res}), 3)
        out.unlink()

    async def test_smoke_flags_truncation(self):
        with live_server(provider([], finish="length", content=(), reasoning_tokens=4096)) as base:
            env = {"GENERATOR": "openai", "LLM_API_KEY": "k", "LLM_BASE_URL": base + "/v1", "LLM_TOKEN_PARAM": "max_completion_tokens"}
            with mock.patch.dict(os.environ, env):
                code = await answer_smoke.main_async(argparse.Namespace(n=1, long=False))
        self.assertEqual(code, 1)
        (answer_run.WORK / "smoke_out.json").unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
