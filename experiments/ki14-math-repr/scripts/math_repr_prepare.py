"""수식 텍스트 표현 비교(MATH_REPR_PROTOCOL.md): 임베딩할 고유 텍스트 목록을 만든다. LLM 호출 없음. 논문 본문을 쓰므로 출력은 .work에만 둔다.
실행: python3 scripts/math_repr_prepare.py  ->  .work/math_repr_texts.json  { texts: [접두 포함 문자열...], arms: {arm: {paper: [{id, ti}]}}, queries: {...} }
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
W = HERE / ".work"
ARMS = {"DBL": "parsed_before", "TEX": "parsed_ki14fix", "RND": "parsed_rendered"}
MIN_CHARS = 50


def norm_len(t):
    return len(re.sub(r"\s+", " ", t).strip())


def alnum(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def main():
    corpus = json.loads((COMMON / "data" / "corpus.json").read_text(encoding="utf-8"))
    by_arxiv = {p["arxivId"]: p["key"] for p in corpus["papers"]}
    prefix = {p["key"]: p["titlePrefix"] for p in corpus["papers"]}
    texts, index = [], {}

    def tid(s):
        if s not in index:
            index[s] = len(texts)
            texts.append(s)
        return index[s]

    out = {"arms": {}, "q_e3": {}, "q_rq2": {}, "rq2_ctx": {}}
    q3 = json.loads((COMMON / "data" / "questions_draft3.json").read_text(encoding="utf-8"))["questions"]
    for q in q3:
        if q.get("track") != "skip":
            out["q_e3"][q["id"]] = tid("query: " + q["question"])
    qr = json.loads((HERE.parent / "rq2-citation-context" / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]
    for arm, d in ARMS.items():
        parsed = {k: json.loads((COMMON / ".work" / d / f"{k}.json").read_text(encoding="utf-8")) for k in prefix}
        out["arms"][arm] = {}
        for k, p in parsed.items():
            cs = [c for s in p["sections"] for c in s["paragraphs"] if norm_len(c["text"]) >= MIN_CHARS]
            out["arms"][arm][k] = [{"id": c["chunkId"], "ti": tid("passage: " + c["text"])} for c in cs]
        out["rq2_ctx"][arm] = {}
        for q in qr:
            paper = parsed[q["citing"]]
            keys = set()
            for ref_key, ref in paper["references"].items():
                tgt = by_arxiv.get(ref.get("arxivId"))
                if tgt is None:
                    t = alnum(ref.get("title") or ref.get("rawText", ""))
                    tgt = next((k for k, pre in prefix.items() if t.startswith(pre) or pre in t[: len(pre) + 40]), None)
                if tgt == q["cited"]:
                    keys.add(ref_key)
            ctx = []
            for c in paper["citations"]:
                if c.get("refKey") in keys and c.get("chunkId") in q["gold_current"] and c["contextSentence"] not in ctx:
                    ctx.append(c["contextSentence"])
            query = " ".join(ctx)
            out["rq2_ctx"][arm][q["id"]] = {"query": query, "ti": tid("query: " + query)}
    out["texts"] = texts
    (W / "math_repr_texts.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print("고유 텍스트", len(texts), "| 팔별 chunk 수", {a: sum(len(v) for v in d.values()) for a, d in out["arms"].items()})
    for q in qr:
        qs = {a: out["rq2_ctx"][a][q["id"]]["query"] for a in ARMS}
        print(q["id"], "ctx 같음" if len(set(qs.values())) == 1 else "ctx 다름 " + str({a: v != qs["DBL"] for a, v in qs.items()}), "| 맥락 길이", len(qs["TEX"]))


if __name__ == "__main__":
    main()
