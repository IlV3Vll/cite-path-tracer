"""Qasper 부분집합을 JSONL로 내보낸다. 사용자 환경(허브 접속 가능)에서 실행한다.

    pip install datasets
    python export_qasper.py --split validation --papers 50 --out qasper_validation_50.jsonl

출력 한 줄 = 논문 한 편:
  {paper_id, title, abstract,
   chunks: [{chunk_id, section, text}],            # 비어 있지 않은 단락 = chunk (제품의 p.ltx_p 단위와 같은 취지)
   questions: [{qid, question, annotations: [{unanswerable, answer_type, evidence_ids, unmatched_evidence}]}]}

evidence_ids는 Qasper 근거 문자열을 단락 텍스트와 (공백 정규화 후) 정확히 일치시켜 chunk_id로 바꾼 것이다.
그림·표 근거("FLOAT SELECTED" 접두)와 일치하지 않는 근거는 unmatched_evidence에 개수만 남긴다.
라이선스: Qasper는 CC-BY-4.0(AllenAI). 인용: Dasigi et al., 2021.

주의: 이 스크립트의 변환 함수는 문서화된 필드 구조를 흉내 낸 모의 데이터로만 테스트했다.
실제 데이터로 처음 돌릴 때 마지막에 출력되는 근거 일치율(matched/total)을 먼저 확인할 것.
"""
import argparse
import json
import re


def norm(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _as_rows(columns_or_rows, keys):
    """HF는 구조체 리스트를 '열 딕셔너리'로 주기도 하고 '행 리스트'로 주기도 한다. 행 리스트로 통일한다."""
    if isinstance(columns_or_rows, dict):
        n = len(columns_or_rows[keys[0]])
        return [{k: columns_or_rows[k][i] for k in keys if k in columns_or_rows} for i in range(n)]
    return list(columns_or_rows)


_ANSWER_KEYS = ["unanswerable", "extractive_spans", "yes_no", "free_form_answer", "evidence"]


def _iter_answers(q_answers):
    """질문 하나의 answers에서 주석자별 답변(dict)을 차례로 꺼낸다.

    문서화된 형태: {"answer": [ {unanswerable, evidence, ...}, ... ], "annotation_id": [...], ...}
    행 리스트 형태: [ {"answer": [...]} , ... ] 도 받는다. 답변 목록이 열 딕셔너리이면 행으로 바꾼다.
    """
    groups = [q_answers] if isinstance(q_answers, dict) else list(q_answers)
    for group in groups:
        answers = group["answer"]
        if isinstance(answers, dict):
            answers = _as_rows(answers, _ANSWER_KEYS)
        for a in answers:
            yield a


def answer_type(a: dict) -> str:
    if a.get("unanswerable"):
        return "unanswerable"
    if a.get("yes_no") is not None:
        return "boolean"
    if a.get("extractive_spans"):
        return "extractive"
    return "abstractive"


def convert(example: dict) -> dict:
    ft = example["full_text"]
    section_names = ft["section_name"]
    paragraphs = ft["paragraphs"]

    chunks, by_text = [], {}
    for si, (name, paras) in enumerate(zip(section_names, paragraphs)):
        for pi, para in enumerate(paras):
            text = norm(para)
            if not text:
                continue
            cid = f"s{si}_p{pi}"
            chunks.append({"chunk_id": cid, "section": name, "text": text})
            by_text.setdefault(text, cid)

    qas = example["qas"]
    q_rows = _as_rows(qas, ["question", "question_id", "answers"])
    questions = []
    for q in q_rows:
        annotations = []
        for a in _iter_answers(q["answers"]):
            ids, unmatched = [], 0
            for ev in a.get("evidence") or []:
                if ev.startswith("FLOAT SELECTED"):
                    unmatched += 1
                    continue
                cid = by_text.get(norm(ev))
                if cid is None:
                    unmatched += 1
                elif cid not in ids:
                    ids.append(cid)
            annotations.append({
                "unanswerable": bool(a.get("unanswerable")),
                "answer_type": answer_type(a),
                "evidence_ids": ids,
                "unmatched_evidence": unmatched,
            })
        questions.append({"qid": q["question_id"], "question": q["question"], "annotations": annotations})

    return {
        "paper_id": example["id"],
        "title": example.get("title", ""),
        "abstract": example.get("abstract", ""),
        "chunks": chunks,
        "questions": questions,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="validation", choices=["train", "validation", "test"])
    ap.add_argument("--papers", type=int, default=50)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    from datasets import load_dataset  # 지연 import: 변환 함수 테스트에는 필요 없다

    ds = load_dataset("allenai/qasper", split=args.split)
    ds = ds.shuffle(seed=args.seed).select(range(min(args.papers, len(ds))))

    matched = total = 0
    with open(args.out, "w", encoding="utf-8") as f:
        for ex in ds:
            row = convert(ex)
            for q in row["questions"]:
                for a in q["annotations"]:
                    matched += len(a["evidence_ids"])
                    total += len(a["evidence_ids"]) + a["unmatched_evidence"]
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    rate = matched / total if total else 0.0
    print(f"papers={len(ds)} evidence matched/total={matched}/{total} ({rate:.1%})")


if __name__ == "__main__":
    main()
