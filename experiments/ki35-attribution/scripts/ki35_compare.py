"""KI-35 P0(제품 프롬프트) 대 V1(프롬프트만 변경) 비교와 오귀속(X) 사용자 확인 묶음.

입력(변형마다 하나씩, `answer_run.py`와 `answer_judge.py`가 만든다):
  .work/ki35/p0/{answer_inputs.json, answer_runs.jsonl, judge/judged.json}
  .work/ki35/v1/{같은 파일들}
사용:
  python3 scripts/ki35_compare.py xcheck    # Gemini가 X=1로 판정한 답변(양쪽 변형 전부) + X=0 답변 표본을 변형 숨기고 섞어 사용자 확인 묶음으로 만든다
  python3 scripts/ki35_compare.py compare   # 표와 사전 고정 판정 규칙. 사용자가 .work/ki35/xcheck_user.json을 저장했으면 확인 결과를 함께 쓴다

판정 규칙(KI35_PROTOCOL.md에 결과 보기 전에 고정): 아래 네 조건을 모두 만족하면 "V1을 RQ2 프롬프트로 쓴다".
  1. X=1인 답변 수: V1이 P0보다 적다(사용자 확인이 있으면 확인으로 확정된 수).
  2. P(요점 재현): 입력 단위 쌍체에서 V1이 낮은 입력 수가 높은 입력 수보다 많지 않다.
  3. U(근거 밖 단정): 입력 단위 쌍체에서 V1이 높은 입력 수가 낮은 입력 수보다 많지 않다.
  4. 과잉 거절(Gold가 근거에 있는데 근거 부족이라고 답함, S5 제외): 답변 수가 V1이 P0보다 많지 않다.
문항 48개(그 중 다중 논문 입력 52개)의 방향 확인이다. 유의성을 주장하지 않는다.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))

from answer_judge import INSTRUCTIONS_SHA, evidence_text, legend  # noqa: E402
from answer_run import payload_hash  # noqa: E402
from answer_score import QUESTIONS, STRATA, fmt, gold_groups, map_gold_papers, mean, score_answer, sign_test  # noqa: E402

BASE = Path(os.environ.get("KI35_BASE", str(HERE / ".work" / "ki35")))
SEED = 20261121
N_X0_SAMPLE = 10   # 사용자 확인에 섞는 X=0 답변 수(채점자가 놓친 오귀속 점검)
VARIANTS = ("p0", "v1")


def load_variant(d: Path, qs: dict[str, dict]) -> dict:
    """변형 하나의 입력·생성·채점을 읽어 입력(해시) 단위 구조로 만든다."""
    data = json.loads((d / "answer_inputs.json").read_text(encoding="utf-8"))
    runs = [json.loads(l) for l in (d / "answer_runs.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    runs = {(r["hash"], r["rep"]): r for r in runs if not r.get("error")}
    judged = json.loads((d / "judge" / "judged.json").read_text(encoding="utf-8"))
    graded, exp = judged["graded"], judged["exp"]
    pmap = (data.get("meta") or {}).get("paperIdMap")
    mapped = map_gold_papers(qs, pmap)
    items: dict[str, dict] = {}
    for it in data["items"]:
        h = payload_hash(it["payload"])
        items.setdefault(h, {"id": it["id"], "stratum": it["stratum"], "payload": it["payload"], "answers": {}})
    for aid, e in exp.items():
        if e["kind"] != "main" or aid not in graded:
            continue
        item, run = items[e["hash"]], runs.get((e["hash"], e["rep"]))
        if run is None:
            continue
        g = graded[aid]
        det = score_answer(run["content"], item["payload"], gold_groups(mapped[item["id"]]))
        expect_insuff = (not det["gold_in_evidence"]) or item["stratum"] == "S5"
        item["answers"][e["rep"]] = {
            "aid": aid, "content": run["content"], "P": sum(g["points"]) / len(g["points"]), "U": g["unsupported"],
            "X": g["misattribution"], "S": int(g["states_insufficient"]),
            "over_refuse": None if expect_insuff else int(g["states_insufficient"]), "D1": det["D1"], "D2": det["D2"],
        }
    return {"items": items, "instructions_sha": judged["instructions_sha"]}


def complete_hashes(v: dict[str, dict], reps: int = 3) -> list[str]:
    """두 변형 모두에서 반복 3개가 전부 채점된 입력만 쓴다."""
    return sorted(h for h in v["p0"]["items"]
                  if all(len(v[k]["items"].get(h, {}).get("answers", {})) == reps for k in VARIANTS))


def hmean(item: dict, metric: str):
    return mean([a[metric] for a in item["answers"].values()])


def summary(v: dict[str, dict], hashes: list[str], x_counts: dict[str, int] | None = None) -> str:
    out = ["| 변형 | 층 | 입력 | P 요점 재현 | U 근거 밖 단정(건/답변) | X=1 답변 | X≥1 입력 | 과잉 거절(답변) | D2 Gold 인용 |", "|---|---|---|---|---|---|---|---|---|"]
    for k in VARIANTS:
        for st in STRATA + ["전체"]:
            hs = [h for h in hashes if st == "전체" or v[k]["items"][h]["stratum"] == st]
            if not hs:
                continue
            ans = [a for h in hs for a in v[k]["items"][h]["answers"].values()]
            n_x = sum(a["X"] for a in ans)
            x_in = sum(1 for h in hs if any(a["X"] for a in v[k]["items"][h]["answers"].values()))
            elig = [a for a in ans if a["over_refuse"] is not None]
            out.append(f"| {k} | {st} | {len(hs)} | {fmt(mean([hmean(v[k]['items'][h], 'P') for h in hs]))} | {fmt(mean([hmean(v[k]['items'][h], 'U') for h in hs]))} | "
                       f"{n_x}/{len(ans)} | {x_in} | {sum(a['over_refuse'] for a in elig)}/{len(elig)} | {fmt(mean([hmean(v[k]['items'][h], 'D2') for h in hs]))} |")
    return "\n".join(out)


def paired(v: dict[str, dict], hashes: list[str], metric: str) -> tuple[int, int, int]:
    """입력 단위(반복 평균) 쌍체: (V1이 높음, V1이 낮음, 같음)."""
    hi = lo = tie = 0
    for h in hashes:
        a, b = hmean(v["p0"]["items"][h], metric), hmean(v["v1"]["items"][h], metric)
        if a is None or b is None or abs(a - b) < 1e-9:
            tie += 1
        elif b > a:
            hi += 1
        else:
            lo += 1
    return hi, lo, tie


def decide(v: dict[str, dict], hashes: list[str], x_counts: dict[str, int] | None = None) -> list[tuple[str, bool, str]]:
    x = x_counts or {k: sum(a["X"] for h in hashes for a in v[k]["items"][h]["answers"].values()) for k in VARIANTS}
    p_hi, p_lo, _ = paired(v, hashes, "P")
    u_hi, u_lo, _ = paired(v, hashes, "U")
    refuse = {k: sum(a["over_refuse"] or 0 for h in hashes for a in v[k]["items"][h]["answers"].values()) for k in VARIANTS}
    return [
        ("1. X=1 답변 수가 V1 < P0", x["v1"] < x["p0"], f"P0 {x['p0']}, V1 {x['v1']}"),
        ("2. P 악화 없음(V1 낮은 입력 ≤ 높은 입력)", p_lo <= p_hi, f"V1 높음 {p_hi}, 낮음 {p_lo}, 부호검정 p={sign_test(p_hi, p_lo):.3f}"),
        ("3. U 악화 없음(V1 높은 입력 ≤ 낮은 입력)", u_hi <= u_lo, f"V1 높음 {u_hi}, 낮음 {u_lo}, 부호검정 p={sign_test(u_lo, u_hi):.3f}"),
        ("4. 과잉 거절 V1 ≤ P0", refuse["v1"] <= refuse["p0"], f"P0 {refuse['p0']}, V1 {refuse['v1']}"),
    ]


def xcheck_pool(v: dict[str, dict], hashes: list[str], rng: random.Random) -> list[dict]:
    """Gemini X=1 답변 전부 + X=0 답변 N_X0_SAMPLE개(양쪽 변형 합쳐서 무작위). 순서를 섞고 변형은 숨긴다."""
    flagged, clean = [], []
    for k in VARIANTS:
        for h in hashes:
            for rep, a in sorted(v[k]["items"][h]["answers"].items()):
                rec = {"variant": k, "hash": h, "rep": rep, "gemini_X": a["X"]}
                (flagged if a["X"] else clean).append(rec)
    picked = flagged + rng.sample(clean, min(N_X0_SAMPLE, len(clean)))
    rng.shuffle(picked)
    for n, rec in enumerate(picked, 1):
        rec["check_id"] = f"K{n:02d}"
    return picked


def cmd_xcheck(args) -> int:
    qs = {q["id"]: q for q in json.loads(QUESTIONS.read_text(encoding="utf-8"))["questions"]}
    v = {k: load_variant(BASE / k, qs) for k in VARIANTS}
    hashes = complete_hashes(v)
    pmap = (json.loads((BASE / "p0" / "answer_inputs.json").read_text(encoding="utf-8")).get("meta") or {}).get("paperIdMap")
    pool = xcheck_pool(v, hashes, random.Random(SEED))
    rule5 = ("5. misattribution: 한 논문의 내용을 다른 논문의 것으로 서술한 문장이 있으면 1, 없으면 0입니다. 논문 ID의 뜻은 [논문 범례]를 봅니다. "
             "다른 논문의 내용을 쓰더라도 어느 논문의 것인지 구분해 밝혔다면 0입니다.")
    lines = ["# 오귀속(X) 확인 묶음", "", "각 항목의 답변이 아래 기준(채점 지시문 규칙 5와 같다)에 따라 오귀속을 담고 있으면 1, 아니면 0으로 판단해",
             "`.work/ki35/xcheck_user.json`에 `[{\"id\":\"K01\",\"misattribution\":0}, ...]` 꼴로 저장합니다. 답변이 어느 변형에서 나왔는지는 알려 주지 않습니다.", "",
             "기준: " + rule5, "", ]
    for rec in pool:
        item = v[rec["variant"]]["items"][rec["hash"]]
        ans = item["answers"][rec["rep"]]
        lines += [f"### 항목 {rec['check_id']}", f"[질문] {item['payload']['question']}", legend([item["payload"]], pmap), "[제공된 근거]",
                  evidence_text(item["payload"]), f"[답변 {rec['check_id']}]", ans["content"].strip(), f"[/답변 {rec['check_id']}]", ""]
    BASE.mkdir(parents=True, exist_ok=True)
    (BASE / "xcheck.md").write_text("\n".join(lines), encoding="utf-8")
    key = [{"check_id": r["check_id"], "variant": r["variant"], "hash": r["hash"], "rep": r["rep"], "gemini_X": r["gemini_X"]} for r in sorted(pool, key=lambda r: r["check_id"])]
    (BASE / "xcheck_key.json").write_text(json.dumps({"seed": SEED, "instructions_sha": INSTRUCTIONS_SHA, "items": key}, ensure_ascii=False, indent=1), encoding="utf-8")
    (BASE / "xcheck_template.json").write_text(json.dumps([{"id": r["check_id"], "misattribution": None} for r in key], ensure_ascii=False, indent=1), encoding="utf-8")
    n_flag = sum(r["gemini_X"] for r in pool)
    print(f"확인 항목 {len(pool)}개(Gemini X=1 {n_flag}개 + X=0 표본 {len(pool) - n_flag}개). {BASE / 'xcheck.md'}")
    return 0


def user_check_counts(v: dict[str, dict], hashes: list[str]) -> tuple[dict[str, int] | None, str]:
    """사용자 확인이 있으면 변형별 '확인으로 확정된 X=1 답변 수'와 설명을 돌려준다."""
    uf, kf = BASE / "xcheck_user.json", BASE / "xcheck_key.json"
    if not (uf.exists() and kf.exists()):
        return None, "사용자 확인 없음(Gemini 판정만)"
    user = {o["id"]: o["misattribution"] for o in json.loads(uf.read_text(encoding="utf-8"))}
    key = json.loads(kf.read_text(encoding="utf-8"))["items"]
    missing = [k["check_id"] for k in key if user.get(k["check_id"]) not in (0, 1)]
    if missing:
        return None, f"사용자 확인이 덜 채워짐(빠진 항목 {missing[:8]})"
    confirmed = {k: 0 for k in VARIANTS}
    notes = []
    for k in VARIANTS:
        flagged = [r for r in key if r["variant"] == k and r["gemini_X"]]
        confirmed[k] = sum(user[r["check_id"]] for r in flagged)
        notes.append(f"{k}: Gemini X=1 {len(flagged)}개 중 확인 {confirmed[k]}개")
    clean = [r for r in key if not r["gemini_X"]]
    notes.append(f"X=0 표본 {len(clean)}개 중 사용자가 오귀속으로 본 것 {sum(user[r['check_id']] for r in clean)}개(채점자가 놓친 비율의 거친 점검)")
    return confirmed, "; ".join(notes)


def cmd_compare(args) -> int:
    qs = {q["id"]: q for q in json.loads(QUESTIONS.read_text(encoding="utf-8"))["questions"]}
    v = {k: load_variant(BASE / k, qs) for k in VARIANTS}
    if v["p0"]["instructions_sha"] != v["v1"]["instructions_sha"]:
        print(f"경고: 채점 지시문 sha가 다르다({v['p0']['instructions_sha']} 대 {v['v1']['instructions_sha']}). 같은 지시문이 아니면 비교하지 않는다.")
        return 2
    all_h = sorted(v["p0"]["items"])
    hashes = complete_hashes(v)
    print(f"채점 지시문 sha {v['p0']['instructions_sha']}. 비교 입력 {len(hashes)}/{len(all_h)}개(두 변형 모두 3회가 채점된 것만).")
    if len(hashes) < len(all_h):
        print("  경고: 채점이 덜 끝난 입력이 있어 제외했다. 결과를 해석하기 전에 빠진 답변을 채운다(answer_judge.py retry).")
    print("\n" + summary(v, hashes))
    x_conf, note = user_check_counts(v, hashes)
    print(f"\n오귀속 사용자 확인: {note}")
    for metric, better in (("P", "높음이 좋음"), ("U", "낮음이 좋음"), ("X", "낮음이 좋음")):
        hi, lo, tie = paired(v, hashes, metric)
        print(f"쌍체 {metric}(입력 단위, {better}): V1 높음 {hi}, 낮음 {lo}, 같음 {tie}, 부호검정 p={sign_test(hi, lo):.3f}")
    print("\n사전 고정 판정 규칙(KI35_PROTOCOL.md):")
    results = decide(v, hashes, x_conf)
    for name, ok, detail in results:
        print(f"  [{'충족' if ok else '미충족'}] {name} — {detail}")
    print(f"\n결론: {'네 조건을 모두 충족 → V1을 RQ2 프롬프트로 쓴다' if all(r[1] for r in results) else '조건을 모두 충족하지는 않음 → 현행(P0) 프롬프트로 RQ2를 진행한다'}. 방향 확인이며 유의성 주장이 아니다.")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("xcheck").set_defaults(fn=cmd_xcheck)
    sub.add_parser("compare").set_defaults(fn=cmd_compare)
    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
