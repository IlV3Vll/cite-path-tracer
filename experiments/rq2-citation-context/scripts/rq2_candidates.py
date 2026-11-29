"""RQ2 문항 작성 전 자료 정리: 코퍼스 안 인용 관계와 인용 chunk 후보를 뽑는다(문항·Gold를 정하지 않는다).

코어 5편(CoT, ZSR, SC, Demo, STaR)이 코퍼스의 다른 논문을 인용하는 관계를 찾는다.
연결: 참고문헌의 arXiv ID가 코퍼스 논문과 같으면 `arxivId`, 아니면 정규화한 제목이 titlePrefix로 시작하면 `title`.
출력: .work/rq2_candidates.json, .work/rq2_candidates.md (저장소에 올리지 않는다)
사용: python3 scripts/rq2_candidates.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
WORK = HERE / ".work"
CORE = ["CoT", "ZSR", "SC", "Demo", "STaR"]


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def main() -> int:
    corpus = json.loads((COMMON / "data" / "corpus.json").read_text(encoding="utf-8"))
    by_arxiv = {p["arxivId"]: p["key"] for p in corpus["papers"]}
    prefix = {p["key"]: p["titlePrefix"] for p in corpus["papers"]}
    parsed = {k: json.loads((COMMON / ".work" / "parsed" / f"{k}.json").read_text(encoding="utf-8")) for k in prefix}
    edges = []
    for citing in CORE:
        paper = parsed[citing]
        for ref_key, ref in paper["references"].items():
            target, via = None, None
            if ref.get("arxivId") in by_arxiv:
                target, via = by_arxiv[ref["arxivId"]], "arxivId"
            else:
                t = norm(ref.get("title") or ref.get("rawText", ""))
                for k, pre in prefix.items():
                    if t.startswith(pre) or pre in t[: len(pre) + 40]:
                        target, via = k, "title"
                        break
            if not target or target == citing:
                continue
            chunks = [{"chunkId": par["chunkId"], "section": sec["heading"], "text": par["text"]}
                      for sec in paper["sections"] for par in sec["paragraphs"] if ref_key in (par.get("referenceIds") or [])]
            abstract = next((par for sec in parsed[target]["sections"] if sec["sectionId"].startswith("abstract") for par in sec["paragraphs"]), None)
            edges.append({"citing": citing, "cited": target, "refKey": ref_key, "label": ref.get("label"), "via": via,
                          "n_citing_chunks": len(chunks), "citing_chunks": chunks,
                          "cited_abstract_chunk": abstract["chunkId"] if abstract else None})
    (WORK / "rq2_candidates.json").write_text(json.dumps(edges, ensure_ascii=False, indent=1), encoding="utf-8")
    lines = ["# RQ2 후보: 코퍼스 안 인용 관계", "", f"관계 {len(edges)}개 (arxivId {sum(e['via']=='arxivId' for e in edges)}, 제목 {sum(e['via']=='title' for e in edges)})", ""]
    for e in edges:
        lines += [f"## {e['citing']} → {e['cited']} ({e['label']}, {e['via']}, 인용 chunk {e['n_citing_chunks']}개, 초록 chunk {e['cited_abstract_chunk']})"]
        for c in e["citing_chunks"]:
            lines += [f"- `{c['chunkId']}` [{c['section']}] {c['text'][:260].replace(chr(10), ' ')}…"]
        lines.append("")
    (WORK / "rq2_candidates.md").write_text("\n".join(lines), encoding="utf-8")
    for e in edges:
        print(f"{e['citing']:>5} → {e['cited']:<8} {e['via']:<7} 인용 chunk {e['n_citing_chunks']:>2}  초록 {e['cited_abstract_chunk']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
