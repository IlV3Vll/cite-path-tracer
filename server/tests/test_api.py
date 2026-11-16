import logging
import unittest

from app.auth import TokenStore
from app.generator import StubGenerator
from app.main import create_app
from app.store import ConversationStore
from tests.helpers import live_server, parse_sse, request, sample_body


class RecordingGenerator(StubGenerator):
    def __init__(self):
        self.inputs = []

    async def stream(self, generation):
        self.inputs.append(generation)
        async for piece in super().stream(generation):
            yield piece


class FailingGenerator:
    name = "failing"

    async def stream(self, generation):
        raise RuntimeError("SECRET-CHUNK-TEXT leaked in exception")
        yield ""  # pragma: no cover


class ApiTest(unittest.TestCase):
    def new_token(self, base):
        status, _, raw = request(base, "/v1/session")
        self.assertEqual(status, 200)
        import json

        return json.loads(raw)["token"]

    def test_chat_streams_chunks_then_done(self):
        with live_server(create_app()) as base:
            token = self.new_token(base)
            status, headers, raw = request(base, "/v1/chat", sample_body(), token)
        self.assertEqual(status, 200)
        self.assertTrue({k.lower(): v for k, v in headers.items()}["content-type"].startswith("text/event-stream"))
        events = parse_sse(raw)
        self.assertTrue(events[-1] == {"done": True})
        answer = "".join(e["chunk"] for e in events if "chunk" in e)
        self.assertIn("T1E1", answer)
        self.assertIn("스텁", answer)
        # 스텁은 근거 본문을 되풀이하지 않는다
        self.assertNotIn("SECRET-CHUNK-TEXT", answer)

    def test_auth_required(self):
        with live_server(create_app()) as base:
            self.assertEqual(request(base, "/v1/chat", sample_body())[0], 401)
            self.assertEqual(request(base, "/v1/chat", sample_body(), "nope")[0], 401)
            self.assertEqual(
                request(base, "/v1/chat", sample_body(), headers={"Authorization": "Basic abc"})[0], 401
            )

    def test_invalid_bodies_are_rejected(self):
        cases = {}
        body = sample_body()
        body["evidence"] = []
        cases["근거 0건"] = body
        body = sample_body()
        body["evidence"][0]["score"] = 0.9
        cases["승인되지 않은 근거 필드(score)"] = body
        body = sample_body()
        body["references"][0]["rawText"] = "raw"
        cases["승인되지 않은 참고문헌 필드(rawText)"] = body
        body = sample_body()
        body["extra"] = {"trail": []}
        cases["최상위 추가 필드(Trail 구조)"] = body
        body = sample_body()
        body["evidence"][1]["evidenceId"] = "T1E1"
        cases["evidenceId 중복"] = body
        body = sample_body()
        body["references"][0]["refKey"] = "bib.other"
        cases["근거가 인용하지 않은 참고문헌"] = body
        body = sample_body()
        body["references"].append(dict(body["references"][0]))
        cases["참고문헌 중복"] = body
        body = sample_body()
        body["evidence"][0]["text"] = "   "
        cases["빈 본문"] = body
        body = sample_body()
        body["question"] = ""
        cases["빈 질문"] = body
        body = sample_body()
        body["evidence"][0]["text"] = "x" * 8001
        cases["본문 한도 초과"] = body
        body = sample_body()
        body["evidence"] = [dict(body["evidence"][1], evidenceId=f"E{i}") for i in range(11)]
        body["references"] = []
        cases["근거 11건"] = body
        with live_server(create_app()) as base:
            token = self.new_token(base)
            for name, payload in cases.items():
                with self.subTest(name):
                    self.assertEqual(request(base, "/v1/chat", payload, token)[0], 422)

    def test_history_is_used_and_isolated_per_user_and_conversation(self):
        rec = RecordingGenerator()
        with live_server(create_app(generator=rec)) as base:
            a, b = self.new_token(base), self.new_token(base)
            request(base, "/v1/chat", sample_body(question="첫 질문"), a)
            request(base, "/v1/chat", sample_body(question="둘째 질문"), a)
            # 같은 conversationId라도 다른 사용자는 이력을 볼 수 없다
            request(base, "/v1/chat", sample_body(question="남의 질문"), b)
            # 같은 사용자라도 다른 conversationId는 이력이 없다
            request(base, "/v1/chat", sample_body(conversation_id="conv-other-0002", question="새 대화"), a)
        history_len = [sum(1 for m in g.messages if m["role"] == "assistant") for g in rec.inputs]
        self.assertEqual(history_len, [0, 1, 0, 0])
        second_roles = [m["content"] for m in rec.inputs[1].messages if m["role"] == "user"]
        self.assertEqual(second_roles[0], "첫 질문")

    def test_history_turn_limit(self):
        rec = RecordingGenerator()
        with live_server(create_app(generator=rec, max_history_turns=2)) as base:
            token = self.new_token(base)
            for i in range(5):
                request(base, "/v1/chat", sample_body(question=f"질문{i}"), token)
        history_len = [sum(1 for m in g.messages if m["role"] == "assistant") for g in rec.inputs]
        self.assertEqual(history_len, [0, 1, 2, 2, 2])

    def test_evidence_is_not_stored(self):
        store = ConversationStore()
        with live_server(create_app(conversation_store=store)) as base:
            token = self.new_token(base)
            request(base, "/v1/chat", sample_body(), token)
        dump = repr(store._turns)
        self.assertIn("왜 [3]을 인용했나요", dump)  # 질문은 저장한다
        self.assertNotIn("SECRET-CHUNK-TEXT", dump)  # 근거 본문은 저장하지 않는다
        self.assertNotIn("SECRET-REF-TITLE", dump)  # 참고문헌 메타데이터도 저장하지 않는다

    def test_logs_do_not_contain_question_or_evidence(self):
        records = []

        class Capture(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())

        handler = Capture(level=logging.DEBUG)
        root = logging.getLogger()
        old_level = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        try:
            with live_server(create_app()) as base:
                token = self.new_token(base)
                request(base, "/v1/chat", sample_body(), token)
            with live_server(create_app(generator=FailingGenerator())) as base:
                token = self.new_token(base)
                status, _, raw = request(base, "/v1/chat", sample_body(), token)
                events = parse_sse(raw)
        finally:
            root.removeHandler(handler)
            root.setLevel(old_level)
        joined = "\n".join(records)
        self.assertIn("chat conversation=", joined)
        for secret in ("SECRET-CHUNK-TEXT", "SECRET-REF-TITLE", "왜 [3]을 인용했나요"):
            self.assertNotIn(secret, joined)
        # 생성 실패 시 클라이언트에는 일반 메시지만 가고 예외 본문은 새지 않는다
        self.assertEqual(events[-1], {"error": "답변을 생성하는 중 오류가 발생했습니다."})
        self.assertNotIn("SECRET-CHUNK-TEXT", raw)

    def test_failed_generation_is_not_stored(self):
        store = ConversationStore()
        with live_server(create_app(generator=FailingGenerator(), conversation_store=store)) as base:
            token = self.new_token(base)
            request(base, "/v1/chat", sample_body(), token)
        self.assertEqual(store._turns, {})

    def test_cors_only_for_allowed_origins(self):
        origin = "chrome-extension://abcdefghijklmnop"
        with live_server(create_app(allowed_origins=[origin])) as base:
            ok = request(
                base, "/v1/chat", None, method="OPTIONS",
                headers={"Origin": origin, "Access-Control-Request-Method": "POST",
                         "Access-Control-Request-Headers": "authorization,content-type"},
            )
            bad = request(
                base, "/v1/chat", None, method="OPTIONS",
                headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
            )
        self.assertEqual(ok[0], 200)
        self.assertEqual(ok[1].get("access-control-allow-origin"), origin)
        self.assertNotIn("access-control-allow-origin", {k.lower() for k in bad[1]})

    def test_no_cors_by_default(self):
        with live_server(create_app()) as base:
            _, headers, _ = request(base, "/v1/session", headers={"Origin": "https://x.example"})
        self.assertNotIn("access-control-allow-origin", {k.lower() for k in headers})


class TokenStoreTest(unittest.TestCase):
    def test_tokens_are_hashed_and_capped(self):
        store = TokenStore(max_sessions=2)
        t1, t2, t3 = store.issue(), store.issue(), store.issue()
        self.assertIsNone(store.verify(t1))  # FIFO로 밀려남
        self.assertIsNotNone(store.verify(t2))
        self.assertIsNotNone(store.verify(t3))
        self.assertNotIn(t3, repr(store._users))  # 원문 토큰은 저장하지 않는다
        self.assertNotEqual(store.verify(t2), store.verify(t3))


if __name__ == "__main__":
    unittest.main()
