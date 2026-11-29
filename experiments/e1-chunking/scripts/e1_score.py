"""E1 채점(검색 수준, LLM 호출 없음). E1_PROTOCOL.md §실행 사양을 그대로 구현한다.

입력(로컬, 저장소에 올리지 않음): .work/e1_units.json, .work/e1_vectors.json, .work/e1_questions_draft3.json, .work/e1_supplement_rq2_candidates_v2.json
출력: .work/e1_results.json(문항별 지표), e1_results_per_question.csv(문항 ID와 hit만, 본문 없음)
실행: python3 scripts/e1_score.py [--vectors 파일] [--questions 파일] [--tag 접미사]  (태그가 있으면 *{태그} 파일에 쓴다)
"""
from __future__ import annotations

import csv
import json
import random
import re
import argparse
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

from validate_key_spans import coverage, toks, grams

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
W = HERE / ".work"
ARMS = ["S", "F400", "F600", "SH"]
B = 3000
K = 5
SEED = 20261122
EXCLUDE_PRIMARY = {"E1-CoT-5"}  # 프로토콜: 오라클에서도 B=3,000자로 통과 불가 → 주 분석 제외·별도 보고
CONFIGS = [("budget", "paper"), ("k5", "paper"), ("budget", "all"), ("k5", "all")]


def merge_overlapping(iv: list[tuple[int, int]]) -> list[tuple[int, int]]:
    out: list[list[int]] = []
    for a, b in sorted(iv):
        if out and a < out[-1][1]:  # 겹칠 때만 합친다(맞닿기만 한 구간은 합치지 않음)
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


def select(order: list[tuple[str, int]], units, mode: str) -> dict[str, list[tuple[int, int]]]:
    """order: [(paper, unit_idx)] 점수순. 예산이면 고유 글자 수 >= B가 될 때까지, k5이면 5개."""
    chosen: dict[str, list[tuple[int, int]]] = defaultdict(list)
    for n, (p, i) in enumerate(order):
        u = units[p]["arms"][ARM_CUR][i]
        chosen[p].append((u["start"], u["end"]))
        if mode == "k5":
            if n + 1 >= K:
                break
        else:
            uniq = sum(b - a for iv in chosen.values() for a, b in merge_overlapping(iv))
            if uniq >= B:
                break
    return {p: merge_overlapping(iv) for p, iv in chosen.items()}


def judge(q, units, sel) -> tuple[int, float, int]:
    texts = {p: [units[p]["text"][a:b] for a, b in iv] for p, iv in sel.items()}
    nspan = hit_spans = 0
    gold_hits = []
    for g in q["gold_spans"]:
        paper = g.get("paper", q.get("paper"))
        ok = True
        for k in g["key_spans"]:
            nspan += 1
            h = coverage(k, texts.get(paper, [])) >= 0.8 if texts.get(paper) else False
            hit_spans += h
            ok &= h
        gold_hits.append(ok)
    hit = int(any(gold_hits) if q["gold_rule"] == "any" else all(gold_hits))
    chars = sum(b - a for iv in sel.values() for a, b in iv)
    return hit, hit_spans / nspan, chars


def oracle_scores(q, units, papers) -> dict[tuple[str, int], float]:
    s = {}
    for p in papers:
        gk = [k for g in q["gold_spans"] if g.get("paper", q.get("paper")) == p for k in g["key_spans"]]
        for i, u in enumerate(units[p]["arms"][ARM_CUR]):
            t = units[p]["text"][u["start"] : u["end"]]
            s[(p, i)] = sum(coverage(k, [t]) for k in gk)
    return s


def boot(diffs_by_cluster: dict[str, list[float]], n=10000, seed=SEED):
    keys = sorted(diffs_by_cluster)
    rng = random.Random(seed)
    vals = []
    for _ in range(n):
        pick = [rng.choice(keys) for _ in keys]
        xs = [d for k in pick for d in diffs_by_cluster[k]]
        vals.append(sum(xs) / len(xs))
    vals.sort()
    return vals[int(0.025 * n)], vals[int(0.975 * n) - 1]


def qboot(diffs: list[float], n=10000, seed=SEED):
    rng = random.Random(seed)
    m = len(diffs)
    vals = sorted(sum(rng.choice(diffs) for _ in range(m)) / m for _ in range(n))
    return vals[int(0.025 * n)], vals[int(0.975 * n) - 1]


def sign_p(pos: int, neg: int) -> float:
    from math import comb

    n = pos + neg
    if n == 0:
        return 1.0
    k = min(pos, neg)
    return min(1.0, 2 * sum(comb(n, i) for i in range(k + 1)) / 2**n)


def main():
    global ARM_CUR
    ap = argparse.ArgumentParser()
    ap.add_argument("--vectors", default=".work/e1_vectors.json")
    ap.add_argument("--questions", default=".work/e1_questions_draft3.json")
    ap.add_argument("--tag", default="")
    args = ap.parse_args()
    TAG = args.tag
    units = json.loads((W / "e1_units.json").read_text(encoding="utf-8"))
    vec = json.loads((HERE / args.vectors).read_text(encoding="utf-8"))
    base = json.loads((HERE / args.questions).read_text(encoding="utf-8"))["questions"]
    supp = json.loads((W / "e1_supplement_rq2_candidates_v2.json").read_text(encoding="utf-8"))["questions"]
    for q in base:
        q["stratum"] = "base"
        q["cluster"] = q["paper"]
        q["paper_pool"] = [q["paper"]]
    for q in supp:
        q["stratum"] = "supp"
        q["cluster"] = q["gold_spans"][0]["paper"]
        q["paper_pool"] = list(q["pool"])
    qs = base + supp
    qv = {k: np.array(v, dtype=np.float32) for k, v in vec["questions"].items()}
    uv = {(p, a): np.array(v, dtype=np.float32) for p, d in vec["units"].items() for a, v in d.items()}
    all_papers = list(units)

    res = {}  # res[qid][arm][config] = dict
    for q in qs:
        res[q["id"]] = {}
        for arm in ARMS:
            ARM_CUR = arm
            res[q["id"]][arm] = {}
            for cfg in CONFIGS:
                mode, pool = cfg
                pp = q["paper_pool"] if pool == "paper" and q["stratum"] == "base" else (q["paper_pool"] if pool == "paper" else all_papers)
                if pool == "paper" and q["stratum"] == "supp":
                    pp = q["paper_pool"]  # 보강 층: 인용·대상 논문 2편만(보조)
                cand = [(p, i) for p in pp for i in range(len(units[p]["arms"][arm]))]
                sc = np.concatenate([uv[(p, arm)] @ qv[q["id"]] for p in pp])
                order = [cand[j] for j in sorted(range(len(cand)), key=lambda j: (-float(sc[j]), j))]
                r = {}
                hit, frac, chars = judge(q, units, select(order, units, mode))
                r.update(hit=hit, frac=frac, chars=chars)
                # 오라클 상한(키 span coverage 합 내림차순, 동률은 순서)
                osc = oracle_scores(q, units, pp)
                oorder = sorted(cand, key=lambda c: (-osc[c], cand.index(c)))
                oh, of, oc = judge(q, units, select(oorder, units, mode))
                r.update(oracle_hit=oh, oracle_chars=oc)
                # 무작위(100회)
                rng = random.Random(SEED + sum(ord(c) for c in q["id"]))
                rh = 0
                for _ in range(100):
                    ro = cand[:]
                    rng.shuffle(ro)
                    rh += judge(q, units, select(ro, units, mode))[0]
                r["random_hit"] = rh / 100
                res[q["id"]][arm][f"{mode}/{pool}"] = r
        print("완료", q["id"], flush=True)
    (W / f"e1_results{TAG}.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")

    # 요약
    def sel_qs(stratum, exclude=True):
        return [q for q in qs if q["stratum"] == stratum and not (exclude and q["id"] in EXCLUDE_PRIMARY)]

    out_lines = []

    def P(s=""):
        print(s)
        out_lines.append(s)

    for stratum, cfgs in [("base", ["budget/paper", "k5/paper", "budget/all", "k5/all"]), ("supp", ["budget/all", "k5/all", "budget/paper"])]:
        qq = sel_qs(stratum)
        P(f"\n=== {stratum} 층 (n={len(qq)}) ===")
        for cfg in cfgs:
            P(f"[{cfg}]")
            P(f"  {'arm':5} {'hit':>7} {'키span hit':>10} {'전달 글자':>9} {'오라클 hit':>10} {'무작위 hit':>10}")
            for arm in ARMS:
                rs = [res[q["id"]][arm][cfg] for q in qq]
                P(f"  {arm:5} {sum(r['hit'] for r in rs):>3}/{len(rs)} {np.mean([r['frac'] for r in rs]):>10.3f} {np.mean([r['chars'] for r in rs]):>9.0f} {sum(r['oracle_hit'] for r in rs):>6}/{len(rs)} {np.mean([r['random_hit'] for r in rs]):>10.3f}")
            for a, b in [("S", "F400"), ("S", "F600"), ("F400", "F600"), ("SH", "S")]:
                d = {}
                dl = []
                pos = neg = 0
                for q in qq:
                    x = res[q["id"]][a][cfg]["hit"] - res[q["id"]][b][cfg]["hit"]
                    d.setdefault(q["cluster"], []).append(x)
                    dl.append(x)
                    pos += x > 0
                    neg += x < 0
                lo, hi = boot(d)
                qlo, qhi = qboot(dl)
                P(f"  {a}−{b}: 평균 {np.mean(dl):+.3f}  논문 클러스터 95% [{lo:+.3f}, {hi:+.3f}]  문항 부트스트랩 [{qlo:+.3f}, {qhi:+.3f}]  불일치 {pos}:{neg} 부호검정 p={sign_p(pos, neg):.3f}")
        # 범주별(기술)
        if stratum == "base":
            P("[범주별 budget/paper 문항 hit (기술 통계)]")
            for cat in ["table_struct", "section_scoped", "paragraph_unit", "list_enum"]:
                cq = [q for q in qq if q["category"] == cat]
                P(f"  {cat:15} n={len(cq)} " + "  ".join(f"{a} {sum(res[q['id']][a]['budget/paper']['hit'] for q in cq)}" for a in ARMS))
    # 예산 불능 문항
    P("\n=== 오라클에서도 통과하지 못하는 문항(budget/paper 또는 budget/all) ===")
    for q in qs:
        cfg = "budget/paper" if q["stratum"] == "base" else "budget/all"
        bad = [a for a in ARMS if not res[q["id"]][a][cfg]["oracle_hit"]]
        if bad:
            P(f"  {q['id']} ({q['stratum']}{', 주 분석 제외' if q['id'] in EXCLUDE_PRIMARY else ''}): 오라클 실패 arm = {bad}")
    (W / f"e1_summary{TAG}.txt").write_text("\n".join(out_lines), encoding="utf-8")

    with (HERE / "results" / f"e1_results_per_question{TAG}.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["id", "stratum", "category", "cluster", "excluded_primary"] + [f"{a}_{c.replace('/', '_')}" for c in ["budget/paper", "k5/paper", "budget/all", "k5/all"] for a in ARMS])
        for q in qs:
            w.writerow([q["id"], q["stratum"], q["category"], q["cluster"], int(q["id"] in EXCLUDE_PRIMARY)] + [res[q["id"]][a][c]["hit"] for c in ["budget/paper", "k5/paper", "budget/all", "k5/all"] for a in ARMS])


if __name__ == "__main__":
    main()
