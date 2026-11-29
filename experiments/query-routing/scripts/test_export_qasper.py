import unittest
from export_qasper import convert, norm

# HF Parquet 판 Qasper의 구조(열 딕셔너리)를 흉내 낸 모의 데이터. 실제 데이터가 아니다.
EX = {
    "id": "0000.00000",
    "title": "T",
    "abstract": "A",
    "full_text": {
        "section_name": ["Intro", "Method"],
        "paragraphs": [["First  paragraph.", ""], ["Second paragraph.", "Third paragraph."]],
    },
    "qas": {
        "question": ["Q1?", "Q2?"],
        "question_id": ["q1", "q2"],
        "answers": [
            {"answer": [
                {"unanswerable": False, "extractive_spans": ["x"], "yes_no": None, "free_form_answer": "",
                 "evidence": ["First paragraph.", "FLOAT SELECTED: Table 1", "no such text"]},
                {"unanswerable": False, "extractive_spans": [], "yes_no": True, "free_form_answer": "",
                 "evidence": ["Third paragraph."]},
            ]},
            {"answer": [
                {"unanswerable": True, "extractive_spans": [], "yes_no": None, "free_form_answer": "", "evidence": []},
            ]},
        ],
    },
}


class ConvertTest(unittest.TestCase):
    def test_chunks_skip_empty_and_normalize(self):
        row = convert(EX)
        self.assertEqual([c["chunk_id"] for c in row["chunks"]], ["s0_p0", "s1_p0", "s1_p1"])
        self.assertEqual(row["chunks"][0]["text"], "First paragraph.")

    def test_evidence_mapping_and_types(self):
        row = convert(EX)
        a1, a2 = row["questions"][0]["annotations"]
        self.assertEqual(a1["evidence_ids"], ["s0_p0"])
        self.assertEqual(a1["unmatched_evidence"], 2)  # FLOAT + 일치 없음
        self.assertEqual(a1["answer_type"], "extractive")
        self.assertEqual(a2["answer_type"], "boolean")
        self.assertEqual(a2["evidence_ids"], ["s1_p1"])
        self.assertEqual(row["questions"][1]["annotations"][0]["answer_type"], "unanswerable")

    def test_row_list_shape(self):
        # 행 리스트 형태도 같은 결과여야 한다
        alt = dict(EX)
        alt["qas"] = [
            {"question": "Q1?", "question_id": "q1", "answers": [{"answer": EX["qas"]["answers"][0]["answer"]}]},
        ]
        row = convert(alt)
        self.assertEqual(len(row["questions"]), 1)
        self.assertEqual(row["questions"][0]["annotations"][0]["evidence_ids"], ["s0_p0"])

    def test_norm(self):
        self.assertEqual(norm(" a \n b\t"), "a b")


if __name__ == "__main__":
    unittest.main()
