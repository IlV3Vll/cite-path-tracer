"""RQ2 조건 C 질의용 인용 맥락 추출 (LLM 호출 없음).

문항마다 현재 논문의 오라클 chunk(gold_current)에서 인용 대상 논문을 가리키는 인용의 contextSentence를 모은다.
인용 대상 연결은 rq2_candidates.py와 같다(참고문헌의 arxivId가 코퍼스 논문과 같으면 그것, 아니면 정규화한 제목 접두).
출력: .work/rq2_c_context.json { id: { refKeys, contexts: [문장...], query } }, query = 맥락 문장을 중복 없이 이은 것.
질의에 질문 원문이나 Gold chunk 본문은 쓰지 않는다. 문항별로 질의를 손으로 고치지 않는다.
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
WORK = HERE / ".work"


def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def main():
    corpus = json.loads((COMMON / "data" / "corpus.json").read_text(encoding="utf-8"))
    by_arxiv = {p["arxivId"]: p["key"] for p in corpus["papers"]}
    prefix = {p["key"]: p["titlePrefix"] for p in corpus["papers"]}
    parsed = {k: json.loads((COMMON / ".work" / "parsed" / f"{k}.json").read_text(encoding="utf-8")) for k in prefix}
    qs = json.loads((HERE / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]
    out = {}
    for q in qs:
        paper = parsed[q["citing"]]
        keys = set()
        for ref_key, ref in paper["references"].items():
            tgt = by_arxiv.get(ref.get("arxivId"))
            if tgt is None:
                t = norm(ref.get("title") or ref.get("rawText", ""))
                tgt = next((k for k, pre in prefix.items() if t.startswith(pre) or pre in t[: len(pre) + 40]), None)
            if tgt == q["cited"]:
                keys.add(ref_key)
        ctx = []
        for c in paper["citations"]:
            if c.get("refKey") in keys and c.get("chunkId") in q["gold_current"] and c["contextSentence"] not in ctx:
                ctx.append(c["contextSentence"])
        out[q["id"]] = {"refKeys": sorted(keys), "contexts": ctx, "query": " ".join(ctx)}
    (WORK / "rq2_c_context.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    for i, v in out.items():
        print(i, v["refKeys"], len(v["contexts"]), len(v["query"]), "|", v["query"][:90].replace("\n", " "))


if __name__ == "__main__":
    main()
