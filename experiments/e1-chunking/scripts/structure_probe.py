"""E1 구조 진단(검색 아님): gold span의 키 span이 모두 한 chunk(창) 안에 들어가는지 코퍼스 텍스트로 계산한다.

S = 제품 chunker chunk, F400/F600 = 문서 전체 텍스트(문단을 공백으로 이음)를 고정 길이로 자른 창(겹침 100/150).
'포함' = 그 gold span의 모든 키 span이 한 chunk(창) 안에서 각각 n-gram coverage>=0.8.
사전 기록하는 예상의 근거이며 결과가 아니다. 로컬 전용 데이터(.work, ../common/.work/parsed)를 읽는다.
실행: python3 scripts/structure_probe.py .work/e1_questions_draft3.json [--by-question]
"""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

from validate_key_spans import coverage, load_corpus


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def windows(chunks: list[dict], size: int, ov: int) -> list[str]:
    text = " ".join(norm(c["text"]) for c in chunks)
    return [text[i : i + size] for i in range(0, max(1, len(text) - ov), size - ov)]


def main(path: Path) -> None:
    data = json.loads(path.read_text(encoding="utf-8"))
    corpus = load_corpus()
    arms = {"S": lambda ch: [c["text"] for c in ch], "F400": lambda ch: windows(ch, 400, 100), "F600": lambda ch: windows(ch, 600, 150)}
    cache = {(p, a): f(corpus[p]) for p in corpus for a, f in arms.items()}
    tab = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    for q in data["questions"]:
        cat = q["category"]
        for g in q["gold_spans"]:
            paper = g.get("paper", q.get("paper"))
            row = []
            for a in arms:
                ok = any(all(coverage(k, [t]) >= 0.8 for k in g["key_spans"]) for t in cache[(paper, a)])
                tab[cat][a][0] += ok
                tab[cat][a][1] += 1
                row.append(int(ok))
            if "--by-question" in sys.argv:
                print(f"{q['id']:12} {paper:5} {g['unit_type']:9} S/F400/F600 = {row}")
    print(f"{'범주':16} {'gold span 수':>10} {'S':>4} {'F400':>5} {'F600':>5}")
    for cat, v in tab.items():
        print(f"{cat:16} {v['S'][1]:>10} {v['S'][0]:>4} {v['F400'][0]:>5} {v['F600'][0]:>5}")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
