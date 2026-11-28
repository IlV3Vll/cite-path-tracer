"""RQ2 C'' 보조 측정(탐색, 통과 기준 없음, LLM 호출 없음): 12문항에서 tctx(제목+인용 맥락, C'' Q)와 hind(사후 정보 상한)의 순위 품질.
사전 등록: RQ2_C2_PROTOCOL.md. 입력: .work/rq2_c_rank_{orig,ctx,sub2,tctx,hind}.json(rq2_c_retrieval.mjs --k 500 --out ... 의 전체 순위).
12문항은 이미 여러 번 본 데이터라 확증이 아니다. 실행: cd experiments/rq2-citation-context && python3 scripts/rq2_c2_tctx_hind.py
"""
from __future__ import annotations

import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
from rq2_c_feasibility import W, auc, boot_ci, is_abs, load_rank, mrr, phi_inv, q_recall_at, recall_at  # noqa: E402

KS = [1, 3, 5, 10, 20, 30]
NAMES = {"orig": "orig(질문 원문)", "ctx": "ctx(인용 맥락)", "sub2": "sub2(제목+마지막 절, 사후)", "tctx": "tctx(제목+ctx, C'' Q)", "hind": "hind(요점, 사후 정보 상한)"}


def d_prime(a: float) -> float:
    return (2 ** 0.5) * phi_inv(min(max(a, 1e-4), 1 - 1e-4))


def main() -> None:
    R = {m: load_rank(f"rq2_c_rank_{m}.json") for m in NAMES}
    ids = sorted(R["ctx"])
    print("| 질의 | AUC 전체Gold | AUC 초록 아닌 Gold | d'(전체) | MRR | " + " | ".join(f"R@{k}" for k in KS) + " | 상위5 중 초록 chunk(문항 평균) |")
    print("|---|---|---|---|---|" + "---|" * len(KS) + "---|")
    for m, name in NAMES.items():
        a_all = statistics.mean(x for i in ids if (x := auc(R[m][i])) is not None)
        a_na = statistics.mean(x for i in ids if (x := auc(R[m][i], True)) is not None)
        ab5 = statistics.mean(sum(1 for c in R[m][i]["top"][:5] if is_abs(c)) for i in ids)
        print(f"| {name} | {a_all:.3f} | {a_na:.3f} | {d_prime(a_all):.2f} | {mrr(R[m]):.3f} | " + " | ".join(f"{recall_at(R[m], k):.2f}" for k in KS) + f" | {ab5:.2f} |")
    print("\n초록 아닌 Gold만(13개) 본 R@k:\n\n| 질의 | " + " | ".join(f"R@{k}" for k in KS) + " |\n|---|" + "---|" * len(KS))
    for m, name in NAMES.items():
        print(f"| {name} | " + " | ".join(f"{recall_at(R[m], k, True):.2f}" for k in KS) + " |")
    print("\n문항별 Recall@5 (Gold 중 상위 5에 든 비율):\n\n| 문항 | Gold 수 | " + " | ".join(NAMES) + " |\n|---|---|" + "---|" * len(NAMES))
    for i in ids:
        print(f"| {i} | {len(R['ctx'][i]['gold'])} | " + " | ".join(f"{q_recall_at(R[m][i], 5):.2f}" for m in NAMES) + " |")
    print("\n쌍 비교 Recall@5 차이(문항 단위 부트스트랩 95%, 12문항·5편이라 구간이 넓다):")
    for a, b in [("tctx", "ctx"), ("hind", "ctx"), ("hind", "tctx")]:
        for k in (5, 10):
            d = [q_recall_at(R[a][i], k) - q_recall_at(R[b][i], k) for i in ids]
            lo, hi = boot_ci(d)
            print(f"- {a} − {b}, R@{k}: {statistics.mean(d):+.3f} [{lo:+.3f}, {hi:+.3f}]")


if __name__ == "__main__":
    main()
