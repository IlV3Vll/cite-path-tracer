"""수식 텍스트 표현 비교 채점(MATH_REPR_PROTOCOL.md 그대로). LLM 호출 없음.
입력: .work/math_repr_texts.json, .work/math_repr_vecs.json  출력: stdout 요약, .work/math_repr_results.json(문항별 값, 본문 없음)
"""
import json
import math
import random
import re
from collections import defaultdict
from math import comb
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
W = HERE / ".work"
SEED = 20261122
B = 10000
K = 5
PAIRS = [("TEX", "RND"), ("DBL", "TEX"), ("DBL", "RND")]


def norm(t):
    return re.sub(r"[^a-z]", "", t.lower())


def sign_p(pos, neg):
    n = pos + neg
    if n == 0:
        return 1.0
    k = min(pos, neg)
    return min(1.0, 2 * sum(comb(n, i) for i in range(k + 1)) / 2 ** n)


def boot(diffs, rng):
    d = np.array(diffs)
    if len(d) == 0:
        return (float("nan"), float("nan"))
    means = [rng.choice(d, len(d), replace=True).mean() for _ in range(B)]
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def main():
    T = json.loads((W / "math_repr_texts.json").read_text(encoding="utf-8"))
    V = np.array(json.loads((W / "math_repr_vecs.json").read_text(encoding="utf-8")), dtype=np.float32)
    arms = T["arms"]
    corpus = json.loads((COMMON / "data" / "corpus.json").read_text(encoding="utf-8"))
    meta = {p["key"]: p for p in corpus["papers"]}
    distractors = [p["key"] for p in corpus["papers"] if p["role"] == "distractor"]
    refs = {k: json.loads((COMMON / ".work" / "parsed_ki14fix" / f"{k}.json").read_text(encoding="utf-8"))["references"] for k in meta}

    def cited_core(cur):
        out = []
        for r in refs[cur].values():
            hit = next((c for c in corpus["papers"] if c["role"] == "core" and c["key"] != cur and (r.get("arxivId") == c["arxivId"] or norm(r.get("title") or "").startswith(c["titlePrefix"]))), None)
            if hit and hit["key"] not in out:
                out.append(hit["key"])
        return out

    def pool_for(arm, papers):
        items = []
        for p in papers:
            for c in arms[arm][p]:
                items.append((p, c["id"], c["ti"]))
        return items

    def ranks(arm, papers, qvec, golds):
        """golds: [(paper, chunkId)] -> {gold: rank}. 풀에 없으면 None."""
        items = pool_for(arm, papers)
        sc = np.array([V[ti] @ qvec for _, _, ti in items])
        out = {}
        for g in golds:
            idx = next((i for i, (p, cid, _) in enumerate(items) if (p, cid) == g), None)
            out[g] = None if idx is None else int(1 + (sc > sc[idx]).sum())
        return out, len(items)

    def gold_ti(arm, g):
        c = next((c for c in arms[arm][g[0]] if c["id"] == g[1]), None)
        return None if c is None else c["ti"]

    q3 = [q for q in json.loads((COMMON / "data" / "questions_draft3.json").read_text(encoding="utf-8"))["questions"] if q.get("track") != "skip"]
    rows = {"E3_B": {}, "E3_A": {}, "RQ2_C": {}}
    missing = []
    for q in q3:
        groups = q.get("gold_groups") or ([[g] for g in q["gold"]] if q.get("gold_rule") == "all" else ([q["gold"]] if q["gold"] else []))
        if not groups:
            continue
        cur = q["current"]
        trail = "D3" if q["trail"] == "D3" else "D0"
        papers_b = [cur, *cited_core(cur)] + (distractors if trail == "D3" else [])
        qvec = V[T["q_e3"][q["id"]]]
        allg = [(g["paper"], g["chunkId"]) for gr in groups for g in gr]
        for name, papers in (("E3_B", papers_b), ("E3_A", [cur])):
            per_arm = {}
            for arm in arms:
                rk, n = ranks(arm, papers, qvec, allg)
                vals, hit = [], True
                for gr in groups:
                    rs = [rk[(g["paper"], g["chunkId"])] for g in gr]
                    rs = [r for r in rs if r is not None]
                    if not rs:  # 풀에 Gold가 하나도 없는 그룹(A 풀: Gold가 다른 논문에 있는 문항). 센티널 순위는 풀 크기에 의존해 가짜 차이를 만들므로 값에서 제외한다
                        missing.append((q["id"], arm, name))
                        hit = False
                        continue
                    best = min(rs)
                    vals.append(math.log2(best))
                    hit &= best <= K
                per_arm[arm] = {"v": float(np.mean(vals)) if vals else None, "hit": bool(hit) and bool(vals)}
            # 영향: Gold 중 하나라도 팔 사이 텍스트가 다른가(풀 밖 gold 제외 전 비교)
            aff = {}
            for a, b in PAIRS:
                aff[f"{a}-{b}"] = any(gold_ti(a, g) != gold_ti(b, g) for g in allg)
            if any(v["v"] is None for v in per_arm.values()):
                continue
            rows[name][q["id"]] = {"arms": per_arm, "aff": aff}
    qr = json.loads((HERE.parent / "rq2-citation-context" / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]
    for q in qr:
        golds = [(q["cited"], c) for c in q["gold_cited"]]
        per_arm = {}
        for arm in arms:
            qvec = V[T["rq2_ctx"][arm][q["id"]]["ti"]]
            rk, n = ranks(arm, [q["cited"]], qvec, golds)
            rs = [r if r is not None else n + 1 for r in rk.values()]
            if any(r is None for r in rk.values()):
                missing.append((q["id"], arm, "RQ2_C"))
            per_arm[arm] = {"v": float(np.mean([math.log2(r) for r in rs])), "hit": all(r <= K for r in rs), "ranks": rs}
        aff = {f"{a}-{b}": any(gold_ti(a, g) != gold_ti(b, g) for g in golds) for a, b in PAIRS}
        rows["RQ2_C"][q["id"]] = {"arms": per_arm, "aff": aff}
    (W / "math_repr_results.json").write_text(json.dumps(rows, indent=1), encoding="utf-8")
    print("풀에 Gold가 없는 그룹(A 풀에서 Gold가 다른 논문에 있는 경우 등) 수:", len(missing), "| E3_B에서:", [m for m in missing if m[2]=="E3_B"] or "없음")
    rng = np.random.default_rng(SEED)
    for name, rs in rows.items():
        n = len(rs)
        print(f"\n== {name} (문항 {n}) ==")
        print("상위5 hit 문항 수:", {a: sum(r['arms'][a]['hit'] for r in rs.values()) for a in arms}, "| 평균 log2 순위(작을수록 좋음):", {a: round(float(np.mean([r['arms'][a]['v'] for r in rs.values()])), 3) for a in arms})
        for a, b in PAIRS:
            for label, sel in (("전체", list(rs)), ("영향 부분집합", [i for i, r in rs.items() if r["aff"][f"{a}-{b}"]])):
                d = [rs[i]["arms"][a]["v"] - rs[i]["arms"][b]["v"] for i in sel]  # 양수 = a가 b보다 순위가 나쁨(log2 큼)
                pos = sum(x > 1e-9 for x in d)
                neg = sum(x < -1e-9 for x in d)
                tie = len(d) - pos - neg
                lo, hi = boot(d, rng)
                hd = sum(rs[i]["arms"][a]["hit"] and not rs[i]["arms"][b]["hit"] for i in sel), sum(rs[i]["arms"][b]["hit"] and not rs[i]["arms"][a]["hit"] for i in sel)
                print(f"  {a}-{b} {label:7s} n={len(sel):2d} 평균차(log2, {a}−{b}) {np.mean(d) if d else float('nan'):+.3f} [{lo:+.3f},{hi:+.3f}] | {b}가 나음 {pos}·{a}가 나음 {neg}·동점 {tie} | 부호검정 p={sign_p(pos, neg):.3f} | hit {a}만 {hd[0]}·{b}만 {hd[1]}")


if __name__ == "__main__":
    main()
