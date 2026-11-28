"""E1 검색 단위 생성(arm별). 논문 본문을 쓰므로 출력은 로컬 .work에만 둔다(저장소에 올리지 않음).

각 단위 = 문서 텍스트 위의 구간 [start,end) + 임베딩 텍스트. 문서 텍스트 = 본문 chunk(공백 정리 후 50자 이상)를 공백 하나로 이은 것.
실행: cd experiments/e1-chunking && python3 scripts/e1_units.py  ->  .work/e1_units.json
"""
from __future__ import annotations

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
PARSED = HERE.parent / "common" / ".work" / "parsed"
CORPUS = ["CoT", "ZSR", "Demo", "SC", "STaR"]
ARMS = {"F400": (400, 100), "F600": (600, 150)}


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def build() -> dict:
    out = {}
    for k in CORPUS:
        p = json.loads((PARSED / f"{k}.json").read_text(encoding="utf-8"))
        chunks = []
        for s in p["sections"]:
            for x in s["paragraphs"]:
                t = norm(x["text"])
                if len(t) >= 50:
                    chunks.append({"id": x["chunkId"], "heading": s["heading"], "text": t})
        doc, spans, pos = [], [], 0
        for c in chunks:
            if doc:
                pos += 1  # 공백 하나
            spans.append((pos, pos + len(c["text"])))
            doc.append(c["text"])
            pos += len(c["text"])
        text = " ".join(doc)
        assert len(text) == pos
        arms = {
            "S": [{"id": c["id"], "start": a, "end": b, "embed": c["text"]} for c, (a, b) in zip(chunks, spans)],
            "SH": [{"id": c["id"], "start": a, "end": b, "embed": f"{c['heading']}\n{c['text']}"} for c, (a, b) in zip(chunks, spans)],
        }
        for arm, (size, ov) in ARMS.items():
            arms[arm] = [
                {"id": f"{arm}_{i}", "start": i, "end": min(len(text), i + size), "embed": text[i : i + size]}
                for i in range(0, max(1, len(text) - ov), size - ov)
            ]
        out[k] = {"text": text, "arms": arms}
    return out


if __name__ == "__main__":
    u = build()
    (HERE / ".work" / "e1_units.json").write_text(json.dumps(u, ensure_ascii=False), encoding="utf-8")
    for k, v in u.items():
        print(k, "문서", len(v["text"]), "자 /", {a: len(x) for a, x in v["arms"].items()})
