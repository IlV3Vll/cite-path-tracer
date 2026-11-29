import unittest

from app.prompt import SYSTEM_PROMPT, build_generation_input, format_evidence
from app.schemas import ChatRequest
from app.store import Turn
from tests.helpers import sample_body


class PromptTest(unittest.TestCase):
    def setUp(self):
        self.request = ChatRequest.model_validate(sample_body())

    def test_evidence_block_has_ids_location_and_reference_info(self):
        text = format_evidence(self.request)
        self.assertIn("[근거 T1E1] 논문 1706.03762 · chunk S2_p3 · 섹션 Model Architecture", text)
        self.assertIn("[3] SECRET-REF-TITLE (A. Author, B. Writer, 2016)", text)
        self.assertIn("SECRET-CHUNK-TEXT", text)
        # 인용이 없는 근거에는 문헌 목록이 붙지 않는다
        t1e2 = text.split("[근거 T1E2]")[1]
        self.assertNotIn("서지정보", t1e2)

    def test_messages_order_and_history(self):
        gen = build_generation_input(self.request, [Turn("이전 질문", "이전 답변")])
        roles = [m["role"] for m in gen.messages]
        self.assertEqual(roles, ["system", "user", "assistant", "user"])
        self.assertEqual(gen.messages[1]["content"], "이전 질문")
        self.assertEqual(gen.evidence_ids, ["T1E1", "T1E2"])
        last = gen.messages[-1]["content"]
        self.assertTrue(last.startswith("[근거]"))
        self.assertTrue(last.endswith("[질문]\n" + self.request.question))

    def test_system_prompt_policy_markers(self):
        for marker in ("해석:", "배경지식:", "의도", "부족", "지시문"):
            self.assertIn(marker, SYSTEM_PROMPT)

    def test_unknown_reference_is_marked_without_inventing(self):
        body = sample_body()
        body["references"] = []
        text = format_evidence(ChatRequest.model_validate(body))
        self.assertIn("bib.bib3: 서지정보 없음", text)

    def test_missing_title_is_marked(self):
        body = sample_body()
        body["references"][0]["title"] = None
        body["references"][0]["authors"] = []
        body["references"][0]["year"] = None
        text = format_evidence(ChatRequest.model_validate(body))
        self.assertIn("[3] 제목 미상", text)


if __name__ == "__main__":
    unittest.main()
