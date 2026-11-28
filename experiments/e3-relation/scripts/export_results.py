"""E3 답변 단계의 점수만 본문 없이 `results/`로 내보낸다(재현성용).

입력(로컬 `.work/`, gitignore): answer_inputs.json, answer_runs.jsonl, judge/judged.json
출력(저장소에 둘 수 있음): results/e3_answer_rep_scores.csv, results/e3_judge_sample.csv

내보내지 않는 것: 논문 본문, 근거 passage, 모델 답변 원문, 채점자 인용문(unsupported_quotes).
식별자(질문 ID·Trail·조건·입력 해시·반복 번호)와 점수만 담는다.

사용: python scripts/export_results.py            # 기본 .work
      E3_WORK=.work python scripts/export_results.py
"""
from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
sys.path.insert(0, str(HERE / "scripts"))
from answer_run import WORK  # noqa: E402
from answer_score import load, score_all  # noqa: E402

OUT_DIR = HERE / "results"
JUDGED = WORK / "judge" / "judged.json"

DET = ["n_cited", "n_invalid", "n_groups", "D1", "D2", "D2e", "D3", "F"]
REP_HEADER = ["qid", "stratum", "trail", "cond", "input_hash", "rep", "gold_in_evidence",
              *DET, "n_points", "points_hit", "P", "U", "X", "S"]
SAMPLE_HEADER = ["qid", "input_hash", "rep", "grader", "n_points", "points", "U", "X", "S"]


def cell(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, float):
        return f"{v:.6g}"
    return v


def main() -> int:
    judged = json.loads(JUDGED.read_text(encoding="utf-8"))
    graded, exp = judged["graded"], judged["exp"]
    main_by = {(e["hash"], e["rep"]): graded[a] for a, e in exp.items() if e["kind"] == "main" and a in graded}

    data, runs, qs = load()
    rows = score_all(data, runs, qs)
    OUT_DIR.mkdir(exist_ok=True)

    n_rep = n_graded = 0
    with (OUT_DIR / "e3_answer_rep_scores.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(REP_HEADER)
        for r in sorted(rows, key=lambda r: (r["id"], r["trail"], r["cond"])):
            for rep in sorted(r["reps"], key=int):
                s = r["reps"][rep]
                g = main_by.get((r["hash"], int(rep)))
                n_rep += 1
                n_graded += g is not None
                pts = g["points"] if g else None
                w.writerow([cell(v) for v in [
                    r["id"], r["stratum"], r["trail"], r["cond"], r["hash"], rep, r["gold_in_evidence"],
                    *[s.get(k) for k in DET],
                    len(pts) if pts else None, sum(pts) if pts else None,
                    (sum(pts) / len(pts)) if pts else None,
                    g["unsupported"] if g else None, g["misattribution"] if g else None,
                    int(g["states_insufficient"]) if g else None]])

    # 채점자 일치 표본(24개 답변): 첫 채점·재채점·사용자 채점을 같은 답변 단위로 나란히 둔다.
    key = json.loads((WORK / "judge" / "key.json").read_text(encoding="utf-8"))
    qid_of = {r["hash"]: r["id"] for r in rows}
    main_id = {(e["hash"], e["rep"]): a for a, e in exp.items() if e["kind"] == "main"}
    n_sample = 0
    with (OUT_DIR / "e3_judge_sample.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(SAMPLE_HEADER)
        for s in sorted(key["sample"], key=lambda s: (qid_of[s["hash"]], s["rep"])):
            for who, aid in (("gemini_first", main_id[(s["hash"], s["rep"])]),
                             ("gemini_recheck", s["recheck_id"]), ("user", s["user_id"])):
                g = graded.get(aid)
                if g is None:
                    continue
                w.writerow([cell(v) for v in [qid_of[s["hash"]], s["hash"], s["rep"], who, len(g["points"]),
                                              "".join(str(p) for p in g["points"]), g["unsupported"],
                                              g["misattribution"], int(g["states_insufficient"])]])
                n_sample += 1
    print(f"e3_answer_rep_scores.csv: {n_rep}행 (주 채점 {n_graded}행), e3_judge_sample.csv: {n_sample}행")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
