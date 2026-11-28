"""C1 진단: 키를 올바르게 풀었는데도 C1이 B와 같았던 이유 (LLM 호출 없음, 탐색 분석).

질문: 인용 키를 풀어 정답 논문을 정확히 가리켜도(C1) 왜 S2a·S4에서 B보다 더 맞추지 못했는가.
방법: 문항마다 Gold chunk가 (Trail 전체 안에서, 그 Gold가 속한 논문 안에서) 질문 유사도로 몇 위인지 계산한다.
      "오라클 논문 라우팅"(정답 논문만 검색 대상으로 삼았을 때 hit@5)은 논문 선택 정보가 줄 수 있는 이득의 대략적 상한이다.
입력: .work/batch_1.json(passage, Node batch 1), .work/batch_queries.json(질문 48), .work/c1_results.json(C1 hit·Trail),
      .work/parsed/*.json, questions_draft3.json. 모두 batch_check.mjs·c1.mjs·parse_html.mjs가 만든다.
출력: 표준 출력과 .work/c1_diag.json.

한계(결과 해석 전에 읽는다)
- 벡터는 Node 런타임(batch 1)이고 제품(브라우저 WASM)이 아니다. 같은 batch 1이어도 런타임이 다르면 상위 5개 집합이 49/90만 일치했다(KI-27).
  순위가 경계(3위 대 5위)에 걸린 문항은 제품에서 달라질 수 있다. C1의 hit 값은 batch 16 하네스(.work/c1_results.json)의 것이다.
- 순위 구간 경계(10위, 30위)는 결과를 본 뒤 잡은 기술용 구분이다. 가설 검정이 아니다.
- 오라클 라우팅은 S4(논문별 그룹)에서 그룹당 상위 2개로 계산해 엄격하다. 문항 48개(층별 6~12), Gold는 AI 작성·사용자 승인이며 chunk 본문 대조 여부는 확인하지 못했다.
"""
from __future__ import annotations

import json
import os
import re
import sys

import numpy as np

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__))) + "/"  # 실험 폴더
ln = lambda t: len(re.sub(r"\s+", " ", t).strip())  # noqa: E731


def main() -> int:
    parsed = {f[:-5]: json.load(open(W + "../common/.work/parsed/" + f, encoding="utf-8")) for f in os.listdir(W + "../common/.work/parsed") if f.endswith(".json")}
    chunks = [(k, p["chunkId"]) for k in sorted(parsed) for s in parsed[k]["sections"] for p in s["paragraphs"] if ln(p["text"]) >= 50]
    P = np.array(json.load(open(W + ".work/batch_1.json")))
    Q = np.array(json.load(open(W + ".work/batch_queries.json")))
    qs = [q for q in json.load(open(W + "../common/data/questions_draft3.json", encoding="utf-8"))["questions"] if q.get("track") != "skip"]
    if not (len(chunks) == len(P) and len(qs) == len(Q)):
        print(f"입력 크기 불일치: chunk {len(chunks)} 대 벡터 {len(P)}, 질문 {len(qs)} 대 벡터 {len(Q)}", file=sys.stderr)
        return 1
    c1 = json.load(open(W + ".work/c1_results.json", encoding="utf-8"))
    rows = {(r["id"], r["trail"]): r for r in c1["rows"]}
    trails = c1["trails"]

    def groups(q):
        if q.get("gold_rule") == "all" and q.get("gold_groups"):
            return [[(g["paper"], g["chunkId"]) for g in grp] for grp in q["gold_groups"]]
        if q.get("gold_rule") == "any":
            return [[(g["paper"], g["chunkId"]) for g in q["gold"]]]
        return None

    out = []
    for qi, q in enumerate(qs):
        gs, r = groups(q), rows.get((q["id"], "D0"))
        if gs is None or r is None:
            continue
        s = P @ Q[qi]
        idx = [i for i, c in enumerate(chunks) if c[0] in set(trails[q["current"]]["D0"])]
        trail_order = sorted(idx, key=lambda i: -s[i])
        n = len(gs)
        per = 5 if n == 1 else max(5 // n, 2)
        info, ok_oracle = [], True
        for grp in gs:
            paper = {g[0] for g in grp}
            rk = sorted([i for i in idx if chunks[i][0] in paper], key=lambda i: -s[i])
            in_paper = min((k + 1 for k, i in enumerate(rk) if chunks[i] in set(grp)), default=None)
            trail = min((k + 1 for k, i in enumerate(trail_order) if chunks[i] in set(grp)), default=None)
            info.append({"gold": [f"{a}:{b}" for a, b in grp], "trail_rank": trail, "in_paper_rank": in_paper, "paper_chunks": len(rk),
                         "gold_paper_is_current": q["current"] in paper})
            if in_paper is None or in_paper > per:
                ok_oracle = False
        out.append({"id": q["id"], "stratum": q["stratum"], "B": r["B"]["hit"], "C1": r["C1"]["hit"], "A": r["A"]["hit"],
                    "keyed": r["c1"]["keyed"], "oracle_route": ok_oracle, "groups": info})
    json.dump(out, open(W + ".work/c1_diag.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    print("문항별 (D0): A/B/C1 hit, Gold의 Trail 전체 순위, 정답 논문 안 순위/그 논문 chunk 수")
    for o in out:
        if o["stratum"] in ("S1", "S2a", "S4") or not o["C1"]:
            g = " ; ".join(f"{'+'.join(x['gold'])[:40]} trail#{x['trail_rank']} paper#{x['in_paper_rank']}/{x['paper_chunks']}" for x in o["groups"])
            print(f"  {o['id']:8} A{int(o['A'])} B{int(o['B'])} C1{int(o['C1'])} key{int(o['keyed'])} | {g}")

    print("\n층   n  B  C1  오라클논문라우팅 | C1이 놓친 문항의 정답 논문 내 순위(최악 그룹) ≤10 / 11~30 / >30")
    tot = [0, 0, 0]
    for st in ["S1", "S2a", "S2b", "S3", "S4"]:
        sub = [o for o in out if o["stratum"] == st]
        miss = [o for o in sub if not o["C1"]]
        worst = [max([x["in_paper_rank"] for x in o["groups"] if x["in_paper_rank"]] or [999]) for o in miss]
        c = [sum(w <= 10 for w in worst), sum(10 < w <= 30 for w in worst), sum(w > 30 for w in worst)]
        tot = [a + b for a, b in zip(tot, c)]
        print(f"{st:4}{len(sub):2d} {sum(o['B'] for o in sub):2d} {sum(o['C1'] for o in sub):3d}  {sum(o['oracle_route'] for o in sub):2d}               | {c[0]} / {c[1]} / {c[2]}")
    print(f"합계 (C1이 놓친 {sum(tot)}문항)                              | {tot[0]} / {tot[1]} / {tot[2]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
