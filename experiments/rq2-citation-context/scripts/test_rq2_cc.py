import re
import unittest
from pathlib import Path

from rq2_cc_instructions import CC_INSTRUCTIONS, CC_INSTRUCTIONS_SHA

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
E3 = HERE.parent / "e3-relation"  # 공용 도구·데이터(.work, corpus.json, answer_*.py)는 e3-relation에 있다


class RQ2CCInstructions(unittest.TestCase):
    def test_sha_is_frozen(self):
        self.assertEqual(CC_INSTRUCTIONS_SHA, "5d0322715522")

    def test_rule4_exception_phrase(self):
        self.assertIn("한 문장에 근거가 여러 개 붙은 경우, 해당 근거가 문장 내 자기 몫의 주장(또는 일부 주장)을 정확히 뒷받침하면 1로 봅니다", CC_INSTRUCTIONS)

    def test_does_not_touch_e3_instruction(self):
        from answer_judge import INSTRUCTIONS_SHA
        self.assertEqual(INSTRUCTIONS_SHA, "6d9189e76d92")

    def test_doc_copy_matches(self):
        md = (HERE / "docs" / "RQ2_CC_JUDGE.md").read_text(encoding="utf-8")
        block = re.search(r"```\n(.*?)\n```", md, re.S).group(1)
        self.assertEqual(block.strip(), CC_INSTRUCTIONS.strip())
        self.assertIn(CC_INSTRUCTIONS_SHA, md)


if __name__ == "__main__":
    unittest.main()
