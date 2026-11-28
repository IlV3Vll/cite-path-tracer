"""RQ2 C' 후보 2(실제 계획기 분해) 검색 결과 요약(LLM 호출 없음, 탐색).

입력: .work/rq2_planner_plans.jsonl(계획), .work/rq2_c_plan.json(질의 전부 교대 병합 앞 5개, 주), .work/rq2_c_plan_last.json(마지막 질의만, 보조),
      비교용 .work/rq2_c_results.json(원문), rq2_c_results_ctx.json(맥락), rq2_c_rank_sub1/sub2.json(규칙 기반 s1·s2, 앞 5개).
문항 단위로 반복 3회의 Gold 적중 비율(found/total)을 평균한다. 12문항, 기술 통계, 변형을 고르는 용도가 아니다.
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from pathlib import Path

W = Path(__file__).resolve().parents[2] / "rq2-citation-context" / ".work"  # 로컬 작업 폴더(실험 폴더/.work)


def rows(name):
    return json.loads((W / name).read_text(encoding="utf-8"))["rows"]


def top5(r):
    """k=500으로 뽑은 파일의 found·hit는 상위 500 기준이라 상위 5개로 다시 계산한다."""
    t = r["top"][:5]
    f = sum(g in t for g in r["gold"])
    return {**r, "top": t, "found": f, "total": len(r["gold"]), "hitAll": f == len(r["gold"]), "hitAny": f > 0}


def by_q(rs):
    d = defaultdict(list)
    for r in (top5(x) for x in rs):
        d[r["id"].split(".")[0]].append(r)
    return d


def main():
    plans = [json.loads(l) for l in (W / "rq2_planner_plans.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    nq = defaultdict(list)
    for p in plans:
        nq[p["key"].split(".")[0]].append(len(p["plan"]["queries"]))
    P = by_q(rows("rq2_c_plan.json"))
    L = by_q(rows("rq2_c_plan_last.json"))
    fixed = {
        "원문": by_q(rows("rq2_c_results.json")), "맥락(사전 등록 C)": by_q(rows("rq2_c_results_ctx.json")),
        "규칙 s1": by_q(rows("rq2_c_rank_sub1.json")),
        "규칙 s2": by_q(rows("rq2_c_rank_sub2.json")),
    }

    def frac(rs, gold_n=None):
        # 앞 5개 기준으로 Gold 적중 비율을 다시 계산한다(출력의 found는 top 기준이라 그대로 쓴다)
        return sum(r["found"] / r["total"] for r in rs) / len(rs)

    ids = sorted(P)
    out = ["# RQ2 C' 후보 2 — 실제 계획기(gpt-6-luna) 분해 검색 결과 (인용 대상 논문 한 편, 앞 5개, 문항 12개)\n",
           f"계획 36건: 질의 수 {dict(Counter(n for v in nq.values() for n in v))}(1개는 분해하지 않음). 모든 질의 scope는 local이라 초록 chunk 자동 첨부는 없다. 계획기는 질의를 영어로 바꿔 썼다.\n",
           "| 문항 | 계획 질의 수(반복 3) | Gold 수 | 계획 전체 병합 앞 5: 적중(반복별) | 마지막 질의만: 적중(반복별) |\n|---|---|---|---|---|"]
    for i in ids:
        pr, lr = P[i], L[i]
        out.append(f"| {i} | {nq[i]} | {pr[0]['total']} | {', '.join(f'{r['found']}' for r in pr)} | {', '.join(f'{r['found']}' for r in lr)} |")
    out.append("\n## 비교 (문항 평균 Gold 적중 비율, 앞 5개)\n\n| 방법 | 적중 비율 | 전부 hit 문항 | 일부 이상 hit 문항 |\n|---|---|---|---|")

    def summarize(name, d, rep=True):
        fr, al, an = [], [], []
        for i in ids:
            rs = d[i]
            fr.append(frac(rs))
            al.append(sum(r["hitAll"] for r in rs) / len(rs))
            an.append(sum(r["hitAny"] for r in rs) / len(rs))
        out.append(f"| {name} | {sum(fr) / len(fr):.2f} | {sum(al):.1f}/12 | {sum(an):.1f}/12 |")

    for k, v in fixed.items():
        summarize(k, v)
    summarize("계획기 전체 병합(주)", P)
    summarize("계획기 마지막 질의만(보조)", L)
    out.append("\n전부/일부 hit 문항 수는 반복 3회의 평균이다(소수 가능). 반복 간 변동이 있으면 문항별 표에서 보인다. 단일 모델·12문항·temperature 1의 3회 반복이다.")
    print("\n".join(out))


if __name__ == "__main__":
    main()
