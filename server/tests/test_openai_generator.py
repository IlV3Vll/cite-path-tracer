"""OpenAI 호환 어댑터 테스트. 실제 제공자·키 없이, 로컬 가짜 OpenAI 호환 서버로 확인한다."""
import json
import os
import unittest
from unittest import mock

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from app.generator import (
    DEFAULT_LLM_BASE_URL,
    DEFAULT_LLM_MODEL,
    OpenAICompatibleGenerator,
    make_generator,
)
from app.prompt import GenerationInput
from tests.helpers import live_server


def fake_provider(captured):
    app = FastAPI()

    @app.post("/v1/chat/completions")
    async def completions(request: Request):
        captured.append({"auth": request.headers.get("authorization"), "body": await request.json()})

        def event(delta, finish=None):
            payload = {
                "id": "x", "object": "chat.completion.chunk", "created": 0, "model": "m",
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }
            return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

        async def body():
            # 추론 모델처럼 content 없이 reasoning만 담긴 델타, 빈 choices 이벤트가 섞여 온다.
            yield event({"role": "assistant", "reasoning": "생각 중"})
            yield 'data: {"id":"x","object":"chat.completion.chunk","created":0,"model":"m","choices":[]}\n\n'
            yield event({"content": "근거 "})
            yield event({"content": "[T1E1]에 따르면"})
            yield event({}, finish="stop")
            yield "data: [DONE]\n\n"

        return StreamingResponse(body(), media_type="text/event-stream")

    return app


class OpenAICompatibleGeneratorTest(unittest.IsolatedAsyncioTestCase):
    async def test_streams_only_content_and_sends_expected_request(self):
        captured = []
        with live_server(fake_provider(captured)) as base:
            gen = OpenAICompatibleGenerator(
                model="openai/gpt-oss-120b", api_key="test-key", base_url=base + "/v1"
            )
            messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "q"}]
            pieces = [p async for p in gen.stream(GenerationInput(messages=messages, evidence_ids=["T1E1"]))]
        self.assertEqual(pieces, ["근거 ", "[T1E1]에 따르면"])
        sent = captured[0]
        self.assertEqual(sent["auth"], "Bearer test-key")
        self.assertEqual(sent["body"]["model"], "openai/gpt-oss-120b")
        self.assertEqual(sent["body"]["messages"], messages)
        self.assertEqual(sent["body"]["temperature"], 0)
        self.assertEqual(sent["body"]["max_tokens"], 4096)
        self.assertTrue(sent["body"]["stream"])


class RequestParamsTest(unittest.TestCase):
    def gen(self, **kw):
        return OpenAICompatibleGenerator(model="m", api_key="k", base_url="http://localhost:9/v1", **kw)

    def test_default_keeps_existing_behavior(self):
        self.assertEqual(self.gen().request_params(100, 0), {"max_tokens": 100, "temperature": 0})

    def test_max_completion_tokens_and_no_temperature(self):
        gen = self.gen(token_param="max_completion_tokens", send_temperature=False)
        self.assertEqual(gen.request_params(100, 0), {"max_completion_tokens": 100})

    def test_rejects_unknown_token_param(self):
        with self.assertRaises(ValueError):
            self.gen(token_param="max_new_tokens")

    def test_temperature_override_applies_to_every_call(self):
        gen = self.gen(token_param="max_completion_tokens", temperature_override=1)
        self.assertEqual(gen.request_params(100, 0), {"max_completion_tokens": 100, "temperature": 1})

    def test_env_configures_options(self):
        env = {"LLM_API_KEY": "k", "LLM_TOKEN_PARAM": "max_completion_tokens", "LLM_TEMPERATURE": "1"}
        with mock.patch.dict(os.environ, env, clear=True):
            gen = make_generator("openai")
        self.assertEqual(gen.request_params(5, 0), {"max_completion_tokens": 5, "temperature": 1.0})
        with mock.patch.dict(os.environ, {"LLM_API_KEY": "k", "LLM_TEMPERATURE": "omit"}, clear=True):
            self.assertEqual(make_generator("openai").request_params(5, 0), {"max_tokens": 5})
        with mock.patch.dict(os.environ, {"LLM_API_KEY": "k"}, clear=True):
            self.assertEqual(make_generator("openai").request_params(5, 0), {"max_tokens": 5, "temperature": 0})
        with mock.patch.dict(os.environ, {"LLM_API_KEY": "k", "LLM_TEMPERATURE": "abc"}, clear=True):
            with self.assertRaises(ValueError):
                make_generator("openai")


class MakeGeneratorTest(unittest.TestCase):
    def test_stub(self):
        self.assertEqual(make_generator("stub").name, "stub")

    def test_openai_requires_key(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(ValueError):
                make_generator("openai")

    def test_openai_defaults_and_overrides(self):
        with mock.patch.dict(os.environ, {"GROQ_API_KEY": "k"}, clear=True):
            gen = make_generator("openai")
            self.assertEqual(gen._model, DEFAULT_LLM_MODEL)
            self.assertEqual(str(gen._client.base_url).rstrip("/"), DEFAULT_LLM_BASE_URL)
        env = {"LLM_API_KEY": "k", "LLM_MODEL": "other/model", "LLM_BASE_URL": "http://localhost:9/v1"}
        with mock.patch.dict(os.environ, env, clear=True):
            gen = make_generator("openai")
            self.assertEqual(gen._model, "other/model")
            self.assertEqual(str(gen._client.base_url).rstrip("/"), "http://localhost:9/v1")

    def test_unknown(self):
        with self.assertRaises(ValueError):
            make_generator("nope")



class CompleteTest(unittest.IsolatedAsyncioTestCase):
    async def test_complete_is_non_streaming_same_model(self):
        captured = []
        app = FastAPI()

        @app.post("/v1/chat/completions")
        async def completions(request: Request):
            captured.append(await request.json())
            return {
                "id": "x", "object": "chat.completion", "created": 0, "model": "m",
                "choices": [{"index": 0, "finish_reason": "stop",
                             "message": {"role": "assistant", "content": '{"action":"no_retrieval"}', "reasoning": "생각"}}],
            }

        with live_server(app) as base:
            gen = OpenAICompatibleGenerator(model="openai/gpt-oss-120b", api_key="k", base_url=base + "/v1")
            text = await gen.complete([{"role": "user", "content": "q"}])
        self.assertEqual(text, '{"action":"no_retrieval"}')  # reasoning은 포함하지 않는다
        self.assertEqual(captured[0]["model"], "openai/gpt-oss-120b")
        self.assertFalse(captured[0].get("stream"))
        self.assertEqual(captured[0]["temperature"], 0)


    async def test_complete_and_stream_use_configured_parameters(self):
        captured = []
        with live_server(fake_provider(captured)) as base:
            gen = OpenAICompatibleGenerator(
                model="m", api_key="k", base_url=base + "/v1", token_param="max_completion_tokens", send_temperature=False
            )
            _ = [p async for p in gen.stream(GenerationInput(messages=[{"role": "user", "content": "q"}], evidence_ids=[]))]
        body = captured[0]["body"]
        self.assertEqual(body["max_completion_tokens"], 4096)
        self.assertNotIn("max_tokens", body)
        self.assertNotIn("temperature", body)


if __name__ == "__main__":
    unittest.main()
