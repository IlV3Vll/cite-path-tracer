"""E1 키 span 유효성 검사 (LLM 호출 없음, 로컬 전용 데이터 사용).

입력: .work/e1_questions_draft*.json(논문 발췌 포함, 저장소에 올리지 않음)과 ../e3-relation/.work/parsed/*.json(제품 파서 결과).
검사(프로토콜 E1_PROTOCOL.md §키 span 유효성):
  1) 토큰 수가 4 미만이면 경고한다(연속 n-gram의 구분력이 약하다).
  2) 키 span이 정답 위치 밖의 chunk(5편 전체)에서도 coverage>=0.8이면 보고한다. 정답 위치 = 그 gold span의 키 span 평균 coverage가
     가장 높은 chunk와 같은 섹션의 chunk. 같은 내용을 되풀이한 chunk(예: 부록의 재서술)는 사람이 보고 '정당한 중복'으로 표시한다.
  3) 정답 위치 안에서 coverage>=0.8인 chunk가 하나도 없으면(목록형은 합집합) 오류로 보고한다.
실행: cd experiments/e1-chunking && python3 validate_key_spans.py [.work/e1_questions_draft2.json]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
PARSED = HERE.parent / "e3-relation" / ".work" / "parsed"
CORPUS = ["CoT", "ZSR", "Demo", "SC", "STaR"]


def toks(s: str) -> list[str]:
    return re.findall(r"[a-z0-9]+|[✓✗]", s.lower())


def grams(t: list[str], n: int) -> set[tuple[str, ...]]:
    return {tuple(t[i : i + n]) for i in range(max(0, len(t) - n + 1))}


def coverage(span: str, texts: list[str]) -> float:
    s = toks(span)
    n = min(4, len(s))
    if n == 0:
        return 1.0
    g = grams(s, n)
    have: set[tuple[str, ...]] = set()
    for x in texts:
        have |= grams(toks(x), n)
    return sum(1 for x in g if x in have) / len(g)


def load_corpus() -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for k in CORPUS:
        p = json.loads((PARSED / f"{k}.json").read_text(encoding="utf-8"))
        out[k] = [{"id": x["chunkId"], "sec": s["heading"], "text": x["text"]} for s in p["sections"] for x in s["paragraphs"]]
    return out


def main(path: Path) -> int:
    data = json.loads(path.read_text(encoding="utf-8"))
    corpus = load_corpus()
    problems = 0
    for q in data["questions"]:
        pass
        for gi, g in enumerate(q["gold_spans"]):
            chunks = corpus[g.get("paper", q.get("paper"))]
            keys = g["key_spans"]
            best = max(chunks, key=lambda c: sum(coverage(k, [c["text"]]) for k in keys) / len(keys))
            home = {c["id"] for c in chunks if c["sec"] == best["sec"]}
            for k in keys:
                tag = f"{q['id']} g{gi} [{k[:48]}]"
                if len(toks(k)) < 4:
                    print(f"경고(토큰 {len(toks(k))}개로 짧음): {tag}")
                    problems += 1
                if not any(coverage(k, [c["text"]]) >= 0.8 for c in chunks if c["id"] in home):
                    print(f"오류(정답 위치에서 coverage<0.8): {tag}")
                    problems += 1
                outside = [(p, c["id"]) for p, cs in corpus.items() for c in cs if not (p == g.get("paper", q.get("paper")) and c["id"] in home) and coverage(k, [c["text"]]) >= 0.8]
                if outside:
                    print(f"검토(정답 위치 밖 일치 {len(outside)}곳, 정당한 중복인지 확인): {tag} -> {outside[:3]}")
                    problems += 1
    total = sum(len(g["key_spans"]) for q in data["questions"] for g in q["gold_spans"])
    print(f"키 span {total}개 중 보고 {problems}건")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / ".work" / "e1_questions_draft2.json"))
