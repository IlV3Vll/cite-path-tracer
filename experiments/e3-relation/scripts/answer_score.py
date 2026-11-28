"""E3 답변 단계 결정적 채점(채점자 없음): D1 인용 유효성, D2 Gold 인용, D3 인용 없는 답, F 형식 일치.

입력: .work/answer_inputs.json(요청 180건), .work/answer_runs.jsonl(생성 결과), questions_draft3.json(Gold).
출력: 화면 표와 .work/answer_scores.json(답변·문항 단위 점수).

정의(ANSWER_STAGE_DRAFT §3):
- 인용은 제품 화면 배지 파서와 같은 규칙으로 읽는다(answer_run.parse_citations).
- D1: 답변이 인용한 서로 다른 근거ID 중 이번 요청의 근거에 있는 ID의 비율. 인용이 없으면 계산하지 않는다.
- D2: Gold가 근거 5건 안에 있을 때만 계산. 답변이 Gold chunk의 근거ID를 하나 이상 인용했는가(1/0).
  S1~S3은 Gold 중 하나, S4는 두 논문 그룹마다 하나씩(모두 충족해야 1). S5는 Gold가 없어 계산하지 않는다.
- D2e(보조, 결과를 보기 전에 정의했지만 프로토콜 본문에는 없던 추가 지표): Gold가 근거에 없으면 0으로 두는 종단 지표.
  검색 단계와 답변 단계를 합친 값이라 검색 차이가 그대로 들어간다.
- D3: 인용이 하나도 없는 답변.
- F: 인용 묶음이 모두 정확히 `[T1E1]` 꼴인 답변(인용이 없으면 계산하지 않음).
문항 점수 = 3회 반복의 평균. 조건 비교는 같은 Trail에서 B와 A를 문항별로 짝지어 "B가 높은 문항 수 대 낮은 문항 수"와
정확 이항 부호 검정(동점 제외, 양측)으로 본다.
"""
from __future__ import annotations

import json
import math
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
sys.path.insert(0, str(HERE / "scripts"))
from answer_run import CITE_GROUP, INPUTS, RUNS, WORK, parse_citations, payload_hash  # noqa: E402

QUESTIONS = HERE / "data" / "questions_draft3.json"
OUT = WORK / "answer_scores.json"
STRATA = ["S1", "S2a", "S2b", "S3", "S4", "S5"]


def gold_groups(q: dict) -> list[set[str]]:
    """문항의 Gold를 '충족해야 하는 그룹' 목록으로 바꾼다(그룹 안은 하나만 있으면 됨). S5는 빈 목록."""
    if q.get("gold_groups"):
        return [{f"{g['paper']}:{g['chunkId']}" for g in grp} for grp in q["gold_groups"]]
    gold = {f"{g['paper']}:{g['chunkId']}" for g in q.get("gold", [])}
    alt = {f"{g['paper']}:{g['chunkId']}" for g in q.get("gold_alt", [])}
    if not gold:
        return []
    if q.get("gold_rule") == "all":
        return [{g} for g in sorted(gold)]
    return [gold | alt]


def evidence_chunks(payload: dict) -> dict[str, str]:
    return {e["evidenceId"]: f"{e['paperId']}:{e['chunkId']}" for e in payload["evidence"]}


def score_answer(content: str, payload: dict, groups: list[set[str]]) -> dict:
    """답변 한 건의 결정적 점수. 계산하지 않는 값은 None."""
    id2chunk = evidence_chunks(payload)
    cited, _ = parse_citations(content)
    uniq = list(dict.fromkeys(cited))
    n_groups = len(CITE_GROUP.findall(content))
    nonstd = parse_citations(content)[1]
    valid = [c for c in uniq if c in id2chunk]
    cited_chunks = {id2chunk[c] for c in valid}
    in_evidence = bool(groups) and all(any(c in set(id2chunk.values()) for c in grp) for grp in groups)
    hit = bool(groups) and all(grp & cited_chunks for grp in groups)
    return {
        "n_cited": len(uniq), "n_invalid": len(uniq) - len(valid), "n_groups": n_groups,
        "D1": (len(valid) / len(uniq)) if uniq else None,
        "D2": (1.0 if hit else 0.0) if in_evidence else None,
        "D2e": 1.0 if (in_evidence and hit) else 0.0,
        "D3": 0.0 if uniq else 1.0,
        "F": (1.0 if nonstd == 0 else 0.0) if uniq else None,
        "gold_in_evidence": in_evidence,
    }


def sign_test(won: int, lost: int) -> float:
    """정확 이항 부호 검정 양측 p(동점 제외)."""
    n = won + lost
    if n == 0:
        return 1.0
    k = min(won, lost)
    p = 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2**n
    return min(1.0, p)


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def fmt(x, d=2):
    return "-" if x is None else f"{x:.{d}f}"


def map_gold_papers(qs: dict[str, dict], pmap: dict[str, str] | None) -> dict[str, dict]:
    """입력의 paperId가 논문 키(약어)에서 arXiv ID로 바뀐 경우(KI-35, `meta.paperIdMap`) Gold의 논문도 같은 ID로 바꾼다."""
    if not pmap:
        return qs
    out = {}
    for qid, q in qs.items():
        q = json.loads(json.dumps(q))
        for key in ("gold", "gold_alt"):
            for g in q.get(key) or []:
                g["paper"] = pmap.get(g["paper"], g["paper"])
        for grp in q.get("gold_groups") or []:
            for g in grp:
                g["paper"] = pmap.get(g["paper"], g["paper"])
        out[qid] = q
    return out


def load():
    data = json.loads(INPUTS.read_text(encoding="utf-8"))
    runs = [json.loads(l) for l in RUNS.read_text(encoding="utf-8").splitlines() if l.strip()]
    runs = [r for r in runs if not r.get("error")]
    qs = {q["id"]: q for q in json.loads(QUESTIONS.read_text(encoding="utf-8"))["questions"]}
    return data, runs, map_gold_papers(qs, (data.get("meta") or {}).get("paperIdMap"))


def score_all(data, runs, qs):
    by_hash: dict[str, dict[int, dict]] = defaultdict(dict)
    for r in runs:
        by_hash[r["hash"]][r["rep"]] = r
    rows = []
    for it in data["items"]:
        h = payload_hash(it["payload"])
        reps = by_hash.get(h, {})
        groups = gold_groups(qs[it["id"]])
        per = {rep: score_answer(r["content"], it["payload"], groups) for rep, r in sorted(reps.items())}
        rows.append({"key": it["key"], "id": it["id"], "stratum": it["stratum"], "trail": it["trail"], "cond": it["cond"],
                     "hash": h, "n_reps": len(per), "gold_in_evidence": it["goldInEvidence"], "reps": per})
        # 근거 안 Gold 여부가 입력 단계 계산(answer_inputs.mjs)과 같아야 한다.
        if groups and per:
            assert next(iter(per.values()))["gold_in_evidence"] == it["goldInEvidence"], it["key"]
    return rows


def question_mean(row, metric):
    return mean([s[metric] for s in row["reps"].values()])


def summary_tables(rows) -> str:
    out = []
    out.append("## 1. 답변 수준 요약 (전 입력 180개 × 반복, 공유된 생성은 입력마다 따로 센다)")
    out.append("| 층 | Trail | 조건 | 입력 | 답변 | D3 인용 없음 | F 정확한 꼴 | D1 유효 | Gold 근거 포함 | D2 | D2e |")
    out.append("|---|---|---|---|---|---|---|---|---|---|---|")
    for st in STRATA:
        for trail in ("D0", "D3"):
            for cond in ("A", "B"):
                rs = [r for r in rows if r["stratum"] == st and r["trail"] == trail and r["cond"] == cond]
                if not rs:
                    continue
                answers = [s for r in rs for s in r["reps"].values()]
                gi = sum(1 for r in rs if r["gold_in_evidence"])
                out.append(
                    f"| {st} | {trail} | {cond} | {len(rs)} | {len(answers)} | {fmt(mean([s['D3'] for s in answers]))} | "
                    f"{fmt(mean([s['F'] for s in answers]))} | {fmt(mean([s['D1'] for s in answers]))} | {gi}/{len(rs)} | "
                    f"{fmt(mean([question_mean(r, 'D2') for r in rs]))} | {fmt(mean([question_mean(r, 'D2e') for r in rs]))} |"
                )
    return "\n".join(out)


def paired(rows, metric, require_both_gold=False):
    """층·Trail별 B 대 A 쌍체(문항 점수=반복 평균). (층, Trail) -> (won, lost, tie, n)."""
    idx = {(r["id"], r["trail"], r["cond"]): r for r in rows}
    res = {}
    for st in STRATA:
        for trail in ("D0", "D3"):
            won = lost = tie = 0
            qids = sorted({r["id"] for r in rows if r["stratum"] == st and r["trail"] == trail})
            for qid in qids:
                a, b = idx.get((qid, trail, "A")), idx.get((qid, trail, "B"))
                if not a or not b:
                    continue
                if require_both_gold and not (a["gold_in_evidence"] and b["gold_in_evidence"]):
                    continue
                x, y = question_mean(a, metric), question_mean(b, metric)
                if x is None or y is None:
                    continue
                if abs(x - y) < 1e-9:
                    tie += 1
                elif y > x:
                    won += 1
                else:
                    lost += 1
            if won + lost + tie:
                res[(st, trail)] = (won, lost, tie)
    return res


def paired_table(rows) -> str:
    out = ["## 2. 쌍체 비교 B 대 A (문항 단위, B가 높은 문항 / 낮은 문항 / 동점, 정확 부호 검정 p)"]
    for title, metric, both in [
        ("D2e(Gold 인용, 근거에 Gold가 없으면 0. 검색 차이가 들어 있음)", "D2e", False),
        ("D2(Gold 인용, A·B 근거에 모두 Gold가 있는 문항만)", "D2", True),
        ("D1(유효 인용 비율, 두 조건 모두 인용이 있는 문항만)", "D1", False),
    ]:
        out.append(f"\n**{title}**")
        out.append("| 층 | Trail | B 높음 | B 낮음 | 동점 | p |")
        out.append("|---|---|---|---|---|---|")
        for (st, trail), (w, l, t) in paired(rows, metric, both).items():
            if metric == "D1" and (w + l + t) == 0:
                continue
            out.append(f"| {st} | {trail} | {w} | {l} | {t} | {sign_test(w, l):.3f} |")
    return "\n".join(out)


def noise_table(rows) -> str:
    out = ["## 3. 반복 간 흩어짐(조건 내 노이즈): 같은 입력 3회에서 D2e가 갈린 입력 수"]
    out.append("| 층 | 입력(Gold가 근거에 있는 것) | 3회가 모두 같은 값 | 갈린 입력 |")
    out.append("|---|---|---|---|")
    for st in STRATA[:5]:
        rs = [r for r in rows if r["stratum"] == st and r["gold_in_evidence"] and r["n_reps"] == 3]
        diff = sum(1 for r in rs if len({s["D2e"] for s in r["reps"].values()}) > 1)
        out.append(f"| {st} | {len(rs)} | {len(rs) - diff} | {diff} |")
    return "\n".join(out)


def main() -> int:
    data, runs, qs = load()
    rows = score_all(data, runs, qs)
    missing = [r["key"] for r in rows if r["n_reps"] != 3]
    print(f"입력 {len(rows)}개, 생성 {len(runs)}건. 3회가 아닌 입력: {len(missing)} {missing[:5]}")
    print()
    print(summary_tables(rows))
    print()
    print(paired_table(rows))
    print()
    print(noise_table(rows))
    OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n{OUT} 저장")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
