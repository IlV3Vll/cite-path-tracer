"""RQ2 C 계열(인용 대상 논문 안 검색)의 실현 가능성 정량 분석 (탐색, LLM 호출 없음, 새 조건을 정하지 않음).

입력: .work/rq2_c_rank_{orig,ctx,sub1,sub2}.json(인용 대상 논문 전체 chunk 순위), 채점 결과(ANSWER_WORK=rq2-citation-context/.work/rq2/p0 의 judged.json 등)
출력: 표준 출력(마크다운).

질문: "오라클(CO)에서 본 성공이 검색으로 옮겨질 수 있는가?"를 세 갈래로 나눠 본다.
  1) 순위 품질: Gold가 상위 k에 들어오는지(k에 의존)와 별개로, 질의가 Gold와 비Gold를 얼마나 가르는지(AUC, 등분산 정규 가정의 d').
  2) 신호 대 잡음 모형: 인용 대상 논문의 chunk 수 N과 d'가 주어지면 Gold가 상위 k에 들 확률이 얼마인가, 목표 recall에 필요한 d'는 얼마인가.
  3) 존재→결과 분해: 요점 재현 Pb(q, 조건) ≈ Pb_A(q) + f(q)·(Pb_CO(q) − Pb_A(q)), f = 인용 대상 Gold가 근거에 든 비율.
     A와 CO에서 정한 모형이 C의 관측을 설명하는지로, C와 CO의 차이가 검색 때문인지 활용 능력 때문인지 가른다.
  4) 검정력: 새 문항 세트에서 효과를 보려면 문항이 몇 개 필요한가(쌍체 이분형, 정확 부호 검정).
주의: 12문항(5편에서 나옴), Gold는 제가 작성했고 7문항의 Gold에 초록 chunk가 있다. 12문항을 이미 본 뒤의 사후 분석이며 효과 주장이 아니라 실현 가능성의 크기 추정이다.
실행: cd experiments/rq2-citation-context && ANSWER_WORK=rq2-citation-context/.work/rq2/p0 python3 scripts/rq2_c_feasibility.py
"""
from __future__ import annotations

import json
import math
import random
import re
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
import rq2_judge as J  # noqa: E402

W = HERE / ".work"
KS = [1, 3, 5, 10, 15, 20, 30]
NO_ABSTRACT_QS = ["R01", "R02", "R04", "R07", "R11"]  # 인용 대상 Gold에 초록 chunk가 없는 문항(rq2_questions.json 기준으로 아래에서 다시 계산한다)


def phi(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def phi_inv(p: float) -> float:
    lo, hi = -8.0, 8.0
    for _ in range(80):
        mid = (lo + hi) / 2
        if phi(mid) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def load_rank(name: str) -> dict[str, dict]:
    return {r["id"]: r for r in json.loads((W / name).read_text(encoding="utf-8"))["rows"]}


def is_abs(c: str) -> bool:
    return c.split(":")[1].startswith("abstract")


def gold_ranks(row: dict, only_non_abstract: bool = False) -> tuple[list[int], int]:
    gs = [g for g in row["gold"] if not (only_non_abstract and is_abs(g))]
    return [row["top"].index(g) + 1 for g in gs if g in row["top"]], len(row["top"])


def auc(row: dict, only_non_abstract: bool = False) -> float | None:
    rk, n = gold_ranks(row, only_non_abstract)
    if not rk:
        return None
    # 비Gold 수 = n - |Gold|, Gold가 비Gold보다 앞에 있는 쌍의 비율(Mann-Whitney)
    ng = len(rk)
    neg = n - len([g for g in row["gold"] if g in row["top"]])
    if neg <= 0:
        return None
    gold_all = sorted(row["top"].index(g) + 1 for g in row["gold"] if g in row["top"])
    tot = 0.0
    for r in rk:
        # 이 Gold보다 뒤에 있는 비Gold 수 = (n - r) - (이 Gold 뒤에 있는 다른 Gold 수)
        behind_gold = sum(1 for x in gold_all if x > r)
        tot += (n - r - behind_gold) / neg
    return tot / ng


def recall_at(rows: dict[str, dict], k: int, only_non_abstract: bool = False) -> float:
    hit = tot = 0
    for r in rows.values():
        for g in r["gold"]:
            if only_non_abstract and is_abs(g):
                continue
            tot += 1
            hit += 1 if (g in r["top"][:k]) else 0
    return hit / tot if tot else float("nan")


def q_recall_at(row: dict, k: int) -> float:
    return sum(1 for g in row["gold"] if g in row["top"][:k]) / len(row["gold"])


def mrr(rows: dict[str, dict]) -> float:
    xs = []
    for r in rows.values():
        rk = [r["top"].index(g) + 1 for g in r["gold"] if g in r["top"]]
        xs.append(1 / min(rk) if rk else 0.0)
    return statistics.mean(xs)


def boot_ci(vals: list[float], b: int = 5000, seed: int = 20261122) -> tuple[float, float]:
    rng = random.Random(seed)
    m = len(vals)
    bs = sorted(statistics.mean(vals[rng.randrange(m)] for _ in range(m)) for _ in range(b))
    return bs[int(0.025 * b)], bs[int(0.975 * b) - 1]


def p_in_topk(d: float, n: int, k: int, sims: int = 4000, seed: int = 1) -> float:
    """Gold 1개 + 비Gold n-1개, 비Gold ~ N(0,1), Gold ~ N(d,1)일 때 Gold가 상위 k에 들 확률(몬테카를로)."""
    rng = random.Random(seed)
    ok = 0
    for _ in range(sims):
        g = rng.gauss(d, 1)
        beaten = sum(1 for _ in range(n - 1) if rng.gauss(0, 1) > g)
        ok += 1 if beaten < k else 0
    return ok / sims


def power_sign(n: int, p01: float, p10: float, alpha: float = 0.05, sims: int = 3000, seed: int = 7) -> float:
    """쌍체 이분형: 문항마다 (새 방법만 성공 p01, 기존만 성공 p10, 나머지 동점). 정확 부호 검정(양측)의 검정력."""
    rng = random.Random(seed)

    def pval(a: int, b: int) -> float:
        m = a + b
        if m == 0:
            return 1.0
        kk = min(a, b)
        s = sum(math.comb(m, i) for i in range(kk + 1)) / 2 ** m
        return min(1.0, 2 * s)

    rej = 0
    for _ in range(sims):
        a = b = 0
        for _ in range(n):
            u = rng.random()
            if u < p01:
                a += 1
            elif u < p01 + p10:
                b += 1
        if a > b and pval(a, b) <= alpha:
            rej += 1
    return rej / sims


def main() -> None:
    R = {m: load_rank(f"rq2_c_rank_{m}.json") for m in ("orig", "ctx", "sub1", "sub2") if (W / f"rq2_c_rank_{m}.json").exists()}
    qs = J.load_questions()
    ids = sorted(R["ctx"])
    no_abs = [i for i in ids if not any(c.startswith("abstract") for c in qs[i]["gold_cited"])]
    out = ["# RQ2 C 계열 실현 가능성 분석 (탐색·사후, 12문항, LLM 호출 없음)\n"]
    Ns = [len(R["ctx"][i]["top"]) for i in ids]
    out.append(f"인용 대상 논문 chunk 수 N: 최소 {min(Ns)}, 중앙값 {statistics.median(Ns)}, 최대 {max(Ns)}. Gold chunk 수 {sum(len(R['ctx'][i]['gold']) for i in ids)}개(초록 {sum(1 for i in ids for g in R['ctx'][i]['gold'] if is_abs(g))}개). 초록 Gold가 없는 문항: {', '.join(no_abs)}\n")

    # 1) 순위 품질
    out.append("## 1. 순위 품질 (k와 무관한 지표 + Recall@k 곡선)\n")
    out.append("| 질의 | AUC 전체Gold | AUC 초록 아닌 Gold | d'(전체) | MRR | " + " | ".join(f"R@{k}" for k in KS) + " |")
    out.append("|---|---|---|---|---|" + "---|" * len(KS))
    for m, rows in R.items():
        a1 = [auc(rows[i]) for i in ids if auc(rows[i]) is not None]
        a2 = [auc(rows[i], True) for i in ids if auc(rows[i], True) is not None]
        am = statistics.mean(a1)
        d = math.sqrt(2) * phi_inv(min(max(am, 1e-6), 1 - 1e-6))
        out.append(f"| {m} | {am:.3f} | {statistics.mean(a2):.3f} | {d:.2f} | {mrr(rows):.3f} | " + " | ".join(f"{recall_at(rows, k):.2f}" for k in KS) + " |")
    out.append("\nR@k = 인용 대상 Gold chunk 전체 중 상위 k에 든 비율(20개 기준). 초록 아닌 Gold만(13개) 본 R@k:\n")
    out.append("| 질의 | " + " | ".join(f"R@{k}" for k in KS) + " |\n|---|" + "---|" * len(KS))
    for m, rows in R.items():
        out.append(f"| {m} | " + " | ".join(f"{recall_at(rows, k, True):.2f}" for k in KS) + " |")
    out.append("\nctx의 문항 단위 부트스트랩 95% 구간(문항 12개 재표집, 문항별 Gold 적중 비율 평균):\n")
    out.append("| k | 평균 | 95% 구간 |\n|---|---|---|")
    for k in (5, 10, 15, 20):
        v = [q_recall_at(R["ctx"][i], k) for i in ids]
        lo, hi = boot_ci(v)
        out.append(f"| {k} | {statistics.mean(v):.2f} | [{lo:.2f}, {hi:.2f}] |")

    # 2) 신호 대 잡음 모형
    out.append("\n## 2. 등분산 정규 모형: Gold가 상위 k에 들 확률 (N=100, Gold 1개, 몬테카를로 4000회)\n")
    out.append("| d' | P(상위 5) | P(상위 10) | P(상위 20) |\n|---|---|---|---|")
    for d in (0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0):
        out.append(f"| {d:.1f} | {p_in_topk(d, 100, 5):.2f} | {p_in_topk(d, 100, 10):.2f} | {p_in_topk(d, 100, 20):.2f} |")
    am = statistics.mean(auc(R["ctx"][i]) for i in ids if auc(R["ctx"][i]) is not None)
    d_ctx = math.sqrt(2) * phi_inv(am)
    out.append(f"\n관측 ctx: AUC {am:.3f} → d' ≈ {d_ctx:.2f}. 모형 예측 P(상위 5) = {p_in_topk(d_ctx, int(statistics.median(Ns)), 5):.2f} (관측 Gold 적중 비율 {recall_at(R['ctx'], 5):.2f}). "
               "모형은 비Gold 점수가 서로 독립·등분산이라고 가정하므로 실제 순위 분포(부록·표 chunk가 한꺼번에 높은 점수)와는 어긋날 수 있다.")

    # 3) 존재 → 결과 분해
    out.append("\n## 3. 존재→결과 분해: Pb_C 예측 = Pb_A + f·(Pb_CO − Pb_A)\n")
    data, runs = J.load_data()
    rows = J.build_rows(data, runs, qs)
    j = json.loads((J.JUDGE / "judged.json").read_text(encoding="utf-8"))
    J.attach_judged(rows, j)
    pb = {(r["id"], r["cond"]): J.qmean(r, "Pb") for r in rows}
    tab = ["| 문항 | f(ctx 상위5) | Pb_A | Pb_CO | 예측 Pb_C | 관측 Pb_C | 잔차 |", "|---|---|---|---|---|---|---|"]
    res_all, pred_all, obs_all = [], [], []
    for i in ids:
        f = q_recall_at(R["ctx"][i], 5)
        a, co, c = pb[(i, "A")], pb[(i, "CO")], pb[(i, "C")]
        pred = a + f * (co - a)
        res_all.append(c - pred)
        pred_all.append(pred)
        obs_all.append(c)
        tab.append(f"| {i} | {f:.2f} | {a:.2f} | {co:.2f} | {pred:.2f} | {c:.2f} | {c - pred:+.2f} |")
    out.extend(tab)
    out.append(f"\n평균: 예측 {statistics.mean(pred_all):.3f}, 관측 {statistics.mean(obs_all):.3f}, 잔차 평균 {statistics.mean(res_all):+.3f}. "
               f"A→CO 전체 격차 {statistics.mean(pb[(i, 'CO')] for i in ids) - statistics.mean(pb[(i, 'A')] for i in ids):.3f} 중 "
               f"C가 채운 부분(관측) {statistics.mean(obs_all) - statistics.mean(pb[(i, 'A')] for i in ids):.3f}, 모형이 예측한 부분 {statistics.mean(pred_all) - statistics.mean(pb[(i, 'A')] for i in ids):.3f}.")
    lo, hi = boot_ci(res_all)
    out.append(f"잔차 평균의 문항 부트스트랩 95% 구간 [{lo:+.3f}, {hi:+.3f}] (0을 포함하면 'C의 부족분은 대부분 검색에서 온다'와 모순되지 않는다).")

    # 3b) 초록 Gold가 없는 문항만
    sub = [i for i in no_abs]
    out.append(f"\n초록 Gold가 없는 문항({', '.join(sub)})만: 예측 {statistics.mean([pred_all[ids.index(i)] for i in sub]):.3f}, 관측 {statistics.mean([obs_all[ids.index(i)] for i in sub]):.3f}, "
               f"CO {statistics.mean(pb[(i, 'CO')] for i in sub):.3f}, A {statistics.mean(pb[(i, 'A')] for i in sub):.3f}")

    # 4) k 투영
    out.append("\n## 4. 투영: 근거 개수 k를 늘리면 Pb가 어디까지 가는가 (선형 존재 모형, 분산·방해 효과 없음 가정)\n")
    out.append("| 질의 | " + " | ".join(f"k={k}" for k in (5, 10, 15, 20, 30)) + " |\n|---|---|---|---|---|---|")
    base = {i: (pb[(i, "A")], pb[(i, "CO")]) for i in ids}
    for m, rr in R.items():
        vals = []
        for k in (5, 10, 15, 20, 30):
            vals.append(statistics.mean(base[i][0] + q_recall_at(rr[i], k) * (base[i][1] - base[i][0]) for i in ids))
        out.append(f"| {m} | " + " | ".join(f"{v:.2f}" for v in vals) + " |")
    out.append(f"\n기준: A {statistics.mean(base[i][0] for i in ids):.2f}, CO {statistics.mean(base[i][1] for i in ids):.2f}. "
               "k=10 이상은 서버로 보내는 근거 글자 수(상한 8,000자)와 근거 건수 상한(10건)에 걸린다. k를 늘려도 Gold 외 chunk가 늘어 U·X가 오를 수 있고 이 모형은 그 비용을 보지 않는다.")

    # 5) 검정력
    out.append("\n## 5. 검정력: 새 문항 세트의 크기 (쌍체 이분형, 정확 부호 검정 양측 α=.05)\n")
    out.append("문항마다 (새 방법만 성공 p01, 기존만 성공 p10, 나머지 동점). 시뮬레이션 3000회.\n")
    out.append("| 시나리오 | 문항 수 | 검정력 |\n|---|---|---|")
    for name, p01, p10 in [("큰 효과: 새 방법만 성공 .40, 기존만 .05", .40, .05), ("중간 효과: .25 대 .10", .25, .10), ("작은 효과: .20 대 .10", .20, .10)]:
        for n in (12, 24, 36, 48, 72):
            out.append(f"| {name} | {n} | {power_sign(n, p01, p10):.2f} |")
    # 6) 레버 분석: 후보 풀 축소, 다중 질의 융합의 상한, 같은 예산 교대 병합
    def kind(c: str) -> str:
        sec = c.split(":")[1]
        return "초록" if sec.startswith("abstract") else "표" if "_t" in sec else "부록" if re.match(r"A\d", sec) else "본문"

    from collections import Counter
    pool = Counter(kind(c) for i in ids for c in R["ctx"][i]["top"])
    gk = Counter(kind(g) for i in ids for g in R["ctx"][i]["gold"])
    out.append("\n## 6. 레버 분석 (사후, 12문항)\n")
    out.append(f"후보 풀 구성(12문항 합계 {sum(pool.values())} chunk): {dict(pool)}. Gold 구성: {dict(gk)} (표·부록 Gold는 제가 한 개도 고르지 않았다 → 아래 '부록 제외'의 이득은 이 선택에 기대고 있다).\n")
    out.append("| 질의 | 기본 R@5 | 부록 제외 R@5 | 부록·표 제외 R@5 | 기본 R@10 | 부록·표 제외 R@10 |\n|---|---|---|---|---|---|")

    def rec_drop(rows: dict[str, dict], k: int, drop: tuple[str, ...]) -> float:
        hit = tot = 0
        for i in ids:
            lst = [c for c in rows[i]["top"] if kind(c) not in drop]
            hit += sum(1 for g in rows[i]["gold"] if g in lst[:k])
            tot += len(rows[i]["gold"])
        return hit / tot

    for m, rr in R.items():
        out.append(f"| {m} | {rec_drop(rr, 5, ()):.2f} | {rec_drop(rr, 5, ('부록',)):.2f} | {rec_drop(rr, 5, ('부록', '표')):.2f} | {rec_drop(rr, 10, ()):.2f} | {rec_drop(rr, 10, ('부록', '표')):.2f} |")
    out.append("\n모형으로 본 풀 크기 효과(d'=1.38, 상위 5 확률): " + ", ".join(f"N={n}: {p_in_topk(1.38, n, 5):.2f}" for n in (100, 76, 50, 30)))

    def spearman(a: list[int], b: list[int]) -> float:
        n = len(a)
        ma, mb = sum(a) / n, sum(b) / n
        num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
        return num / math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))

    out.append("\n질의 사이 순위 상관(문항별 Spearman, 평균): 값이 높을수록 질의를 여러 개 합쳐도 새 정보가 적다.\n")
    ms = list(R)
    out.append("| 쌍 | 상관 |\n|---|---|")
    rhos = []
    for a in range(len(ms)):
        for b in range(a + 1, len(ms)):
            cs = []
            for i in ids:
                ra = {c: x + 1 for x, c in enumerate(R[ms[a]][i]["top"])}
                rb = {c: x + 1 for x, c in enumerate(R[ms[b]][i]["top"])}
                cs.append(spearman([ra[c] for c in ra], [rb[c] for c in ra]))
            rhos.append(statistics.mean(cs))
            out.append(f"| {ms[a]}-{ms[b]} | {rhos[-1]:.2f} |")
    out.append("\nm개 질의를 합친 d' = d'·√(m/(1+(m−1)ρ)) (점수 상관 ρ, 잡음이 같은 분산이라고 가정한 근사). m→∞ 상한은 d'/√ρ:\n")
    out.append("| ρ | m=2 배율 | m=3 배율 | 상한 배율 | ctx(1.38)의 상한 d' |\n|---|---|---|---|---|")
    for rho in (0.4, 0.5, 0.6, 0.7):
        out.append(f"| {rho} | {math.sqrt(2 / (1 + rho)):.2f} | {math.sqrt(3 / (1 + 2 * rho)):.2f} | {1 / math.sqrt(rho):.2f} | {1.38 / math.sqrt(rho):.2f} |")

    def interleave(lists: list[list[str]], k: int) -> list[str]:
        res: list[str] = []
        for pos in range(max(map(len, lists))):
            for l in lists:
                if l[pos] not in res:
                    res.append(l[pos])
                if len(res) >= k:
                    return res
        return res

    out.append("\n같은 근거 개수로 교대 병합한 Gold 적중 비율(제품의 순위 교대 병합과 같은 방식):\n")
    out.append("| 조합 | k=5 | k=10 |\n|---|---|---|")
    for combo in [("ctx",), ("orig", "ctx"), ("ctx", "sub1"), ("ctx", "sub2"), ("sub2",)]:
        cells = []
        for k in (5, 10):
            h = t = 0
            for i in ids:
                lst = interleave([R[m][i]["top"] for m in combo], k)
                gs = R["ctx"][i]["gold"]
                h += sum(1 for g in gs if g in lst)
                t += len(gs)
            cells.append(f"{h / t:.2f}")
        out.append(f"| {'+'.join(combo)} | " + " | ".join(cells) + " |")
    out.append("\n재정렬 상한: ctx R@30 = " + f"{recall_at(R['ctx'], 30):.2f}" + ", sub2 R@30 = " + f"{recall_at(R['sub2'], 30):.2f}" + " (상위 30을 완벽히 재정렬할 때 상위 5가 도달할 수 있는 상한, 실제 재정렬 모델은 측정하지 않았다).")
    print("\n".join(out))


if __name__ == "__main__":
    main()
