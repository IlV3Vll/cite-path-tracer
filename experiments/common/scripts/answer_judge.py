"""E3 답변 단계 2층 채점 도구: Gemini 4 Neon 챗봇용 채점 묶음, 붙여넣은 결과 파서, 사용자 표본, 보고.

사용 순서(ANSWER_STAGE_DRAFT §4):
  1) python3 ../common/scripts/answer_judge.py packets      → .work/judge/ 에 채점 묶음(batch_NN.txt), 재채점(recheck.txt),
                                             사용자 표본(user_sample.md, user_grades_template.json), key.json 생성
  2) 사용자가 batch_NN.txt를 Gemini 4 Neon 새 대화마다 하나씩 올려 JSON을 받아 .work/judge/out/ 에 저장
     (recheck.txt도 새 대화에서 한 번 더). 사용자는 user_sample.md를 직접 채점해 .work/judge/user_grades.json 에 저장
  3) python3 ../common/scripts/answer_judge.py parse        → 형식 검증, 빠진 항목·형식 오류 목록, .work/judge/judged.json
  3b) (빠진 답변이 있으면) python3 ../common/scripts/answer_judge.py retry → .work/judge/retry/retry_NN.txt (빠진 답변만, id·지시문 동일).
      Gemini 결과를 .work/judge/out/retry_NN.json 으로 저장하고 3)을 다시 실행한다.
  4) python3 ../common/scripts/answer_judge.py report       → P·U·X·R 층별 표, B 대 A 쌍체, 채점자 일치(Gemini 두 번, Gemini 대 사용자)

채점 단위는 "생성 한 건"(입력 해시 × 반복)이다. 같은 입력의 답변 3개는 한 항목(G###)에 묶어 같은 근거·요점을 한 번만 보여 준다.
채점자에게는 조건(A/B)·Trail·반복 번호를 숨기고 항목·답변 순서를 섞는다.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))
from answer_run import INPUTS, RUNS, WORK, payload_hash  # noqa: E402
from answer_score import STRATA, fmt, gold_groups, mean, sign_test, load, score_all  # noqa: E402
from app.prompt import format_evidence  # noqa: E402
from app.schemas import ChatRequest  # noqa: E402

JUDGE = WORK / "judge"
OUT_DIR = JUDGE / "out"
POINTS = HERE / "data" / "required_points_draft.json"
SEED = 20261121
SAMPLE_PER_STRATUM = 4          # 사용자 층화 표본 24 = 6층 × 4문항 (사용자 확정)
GROUPS_PER_BATCH = 8

# 논문 키 범례(arXiv ID는 corpus.json). 채점자가 오귀속(X)을 판단할 때 쓴다.
PAPER_NAMES = {
    "CoT": "Wei et al. 2022, Chain-of-Thought Prompting", "ZSR": "Kojima et al. 2022, Zero-shot-CoT (Large Language Models are Zero-Shot Reasoners)",
    "SC": "Wang et al. 2022, Self-Consistency", "Demo": "Min et al. 2022, Rethinking the Role of Demonstrations",
    "STaR": "Zelikman et al. 2022, STaR", "L2M": "Zhou et al. 2022, Least-to-Most Prompting",
    "AutoCoT": "Zhang et al. 2022, Auto-CoT", "Cplx": "Fu et al. 2022, Complexity-Based Prompting",
}

INSTRUCTIONS = """당신은 채점자입니다. 아래 항목마다 모델 답변을 채점합니다.

규칙
1. 이 파일에 있는 [질문], [필수 요점], [제공된 근거], [답변]만 사용합니다. 웹 검색, 외부 지식, 이전 대화를 쓰지 않습니다. 당신이 사실이라고 아는 내용이라도 제공된 근거에 없으면 근거에 없는 것으로 취급합니다.
2. 답변이 어떤 시스템·설정에서 나왔는지는 알 수 없고 추측하지 않습니다. 답변의 길이·문체·서식·친절함은 점수와 무관합니다.
3. points: [필수 요점]마다 1 또는 0을 순서대로 적습니다. 답변이 그 요점의 내용(수치 포함)을 정확히 담고 있으면 1, 빠졌거나 틀렸거나 "확인할 수 없다"고만 했으면 0입니다. 요점에 충족 조건이 적혀 있으면 그 조건을 따릅니다. 요점 안의 사실이 하나라도 틀리면 0입니다.
4. unsupported: 답변이 "근거에 나온 내용"처럼 서술한 문장 중 [제공된 근거] 어디에도 뒷받침되지 않는 문장의 개수(0 이상의 정수)입니다. 근거ID가 붙어 있어도 그 근거가 문장을 뒷받침하지 않으면 셉니다. 근거 내용의 재진술·번역·요약은 뒷받침된 것으로 봅니다. 서지정보 줄도 근거입니다. "해석:"·"배경지식:" 표시가 붙은 문장과 "근거에 없다/확인할 수 없다"는 문장은 세지 않습니다. 문제가 된 문장 일부를 unsupported_quotes에 최대 2개, 각 30자 이내로 적습니다(없으면 빈 배열).
5. misattribution: 한 논문의 내용을 다른 논문의 것으로 서술한 문장이 있으면 1, 없으면 0입니다. 논문 키의 뜻은 [논문 범례]를 봅니다. 다른 논문의 내용을 쓰더라도 어느 논문의 것인지 구분해 밝혔다면 0입니다.
6. states_insufficient: 답변이 질문에 필요한 내용이 제공된 근거나 그 논문에 없다고(또는 확인할 수 없다고) 질문의 핵심에 대해 밝혔으면 true, 아니면 false입니다.

출력 형식: JSON 배열 하나만 출력합니다(설명 문장 없이). 답변 한 개당 객체 하나, 항목 순서대로입니다.
[{"id":"<답변 id>","points":[1,0],"unsupported":0,"unsupported_quotes":[],"misattribution":0,"states_insufficient":false}, ...]
points의 길이는 그 항목의 [필수 요점] 개수와 같아야 합니다. 모든 답변 id를 빠짐없이 채점합니다.
"""
INSTRUCTIONS_SHA = hashlib.sha256(INSTRUCTIONS.encode("utf-8")).hexdigest()[:12]


# ───────────────────────── 데이터 준비 ─────────────────────────
def load_points() -> dict:
    return json.loads(POINTS.read_text(encoding="utf-8"))["items"]


def unique_answers(data, runs):
    """(해시, 반복) 단위 생성 → 해시별 정보. 같은 해시를 쓰는 입력 중 첫 입력의 질문·근거를 쓴다."""
    first = {}
    for it in data["items"]:
        first.setdefault(payload_hash(it["payload"]), it)
    by_hash: dict[str, dict[int, dict]] = defaultdict(dict)
    for r in runs:
        if not r.get("error"):
            by_hash[r["hash"]][r["rep"]] = r
    return first, by_hash


def evidence_text(payload: dict) -> str:
    return format_evidence(ChatRequest(**payload))


def render_item(item_id: str, qid: str, payload: dict, points: list[str], answers: list[tuple[str, str]]) -> str:
    lines = [f"### 항목 {item_id}", f"[질문] {payload['question']}", "[필수 요점]"]
    lines += [f"{i}. {p}" for i, p in enumerate(points, 1)]
    lines += ["[제공된 근거]", evidence_text(payload)]
    for aid, text in answers:
        lines += [f"[답변 {aid}]", text.strip(), f"[/답변 {aid}]"]
    return "\n".join(lines)


def legend(payloads, pmap: dict[str, str] | None = None) -> str:
    """pmap: 입력의 paperId가 arXiv ID로 바뀐 경우(`meta.paperIdMap`, 논문 키 → ID). 범례에 ID, 논문 키, 이름을 함께 적는다
    (필수 요점 문구가 논문 키 약어를 쓰므로 채점자가 연결할 수 있어야 한다)."""
    inv = {v: k for k, v in (pmap or {}).items()}
    keys = sorted({e["paperId"] for p in payloads for e in p["evidence"]})
    return "[논문 범례] " + "; ".join(
        f"{k} = " + (f"{inv[k]} = " if k in inv else "") + PAPER_NAMES.get(inv.get(k, k), k) for k in keys)


def pick_sample(first, rng):
    """층별 SAMPLE_PER_STRATUM개 문항(서로 다른 문항)을 시드로 뽑고, 문항마다 고유 입력·반복 하나를 고른다."""
    qs_by_stratum = defaultdict(list)
    for h, it in first.items():
        qs_by_stratum[it["stratum"]].append((it["id"], h))
    sample = []
    for st in STRATA:
        pool = defaultdict(list)
        for qid, h in sorted(qs_by_stratum[st]):
            pool[qid].append(h)
        qids = sorted(pool)
        for qid in rng.sample(qids, min(SAMPLE_PER_STRATUM, len(qids))):
            sample.append((qid, rng.choice(sorted(pool[qid])), rng.choice([1, 2, 3])))
    return sample


def cmd_packets(args) -> int:
    data = json.loads(INPUTS.read_text(encoding="utf-8"))
    runs = [json.loads(l) for l in RUNS.read_text(encoding="utf-8").splitlines() if l.strip()]
    first, by_hash = unique_answers(data, runs)
    points = load_points()
    pmap = (data.get("meta") or {}).get("paperIdMap")
    rng = random.Random(SEED)
    JUDGE.mkdir(parents=True, exist_ok=True)

    hashes = sorted(first)
    rng.shuffle(hashes)
    groups, key_groups = [], {}
    for n, h in enumerate(hashes, 1):
        it = first[h]
        reps = sorted(by_hash[h])
        order = reps[:]
        rng.shuffle(order)
        ans, kmap = [], {}
        for k, rep in enumerate(order, 1):
            aid = f"G{n:03d}.{k}"
            ans.append((aid, by_hash[h][rep]["content"]))
            kmap[aid] = rep
        groups.append((n, it, ans))
        key_groups[f"G{n:03d}"] = {"hash": h, "id": it["id"], "answers": kmap}

    batches = [groups[i:i + args.groups_per_batch] for i in range(0, len(groups), args.groups_per_batch)]
    sizes = []
    for bi, batch in enumerate(batches, 1):
        body = [INSTRUCTIONS, legend([g[1]["payload"] for g in batch], pmap), ""]
        body += [render_item(f"G{n:03d}", it["id"], it["payload"], points[it["id"]]["points"], ans) + "\n" for n, it, ans in batch]
        text = "\n".join(body)
        (JUDGE / f"batch_{bi:02d}.txt").write_text(text, encoding="utf-8")
        sizes.append(len(text))

    sample = [] if args.no_sample else pick_sample(first, rng)
    sample_key, sheet, rc_items = [], [], []
    rc_order = list(range(len(sample)))
    us_order = list(range(len(sample)))
    rng.shuffle(rc_order)
    rng.shuffle(us_order)
    for pos, idx in enumerate(rc_order, 1):
        qid, h, rep = sample[idx]
        it = first[h]
        rc_items.append((f"R{pos:02d}", idx, render_item(f"R{pos:02d}", qid, it["payload"], points[qid]["points"], [(f"R{pos:02d}.1", by_hash[h][rep]["content"])])))
    for pos, idx in enumerate(us_order, 1):
        qid, h, rep = sample[idx]
        it = first[h]
        sheet.append(render_item(f"U{pos:02d}", qid, it["payload"], points[qid]["points"], [(f"U{pos:02d}.1", by_hash[h][rep]["content"])]))
    for idx, (qid, h, rep) in enumerate(sample):
        sample_key.append({"qid": qid, "stratum": first[h]["stratum"], "hash": h, "rep": rep,
                           "recheck_id": next(f"{r[0]}.1" for r in rc_items if r[1] == idx),
                           "user_id": f"U{us_order.index(idx) + 1:02d}.1"})
    all_hashes = [first[h]["payload"] for _, h, _ in sample]
    if args.no_sample:  # KI-35처럼 표본 재채점·사용자 표본이 필요 없는 측정
        key = {"instructions_sha": INSTRUCTIONS_SHA, "seed": SEED, "inputs_sha": next(iter(runs))["inputs_sha"], "groups": key_groups, "sample": []}
        (JUDGE / "key.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")
        n_ans = sum(len(g[2]) for g in groups)
        print(f"항목(고유 입력) {len(groups)}개, 채점 대상 답변 {n_ans}개 → 묶음 {len(batches)}개 (묶음당 {args.groups_per_batch}항목). 표본 없음(--no-sample). 채점 지시문 sha {INSTRUCTIONS_SHA}")
        print(f"묶음 글자 수: 최소 {min(sizes)}, 중앙값 {sorted(sizes)[len(sizes)//2]}, 최대 {max(sizes)}")
        print(f"출력 위치: {JUDGE}")
        return 0
    (JUDGE / "recheck.txt").write_text("\n".join([INSTRUCTIONS, legend(all_hashes, pmap), ""] + [t + "\n" for _, _, t in rc_items]), encoding="utf-8")
    (JUDGE / "user_sample.md").write_text(
        "# 사용자 채점 표본 (24개, 조건 숨김)\n\n채점 기준은 아래 지시문과 같습니다. 결과는 `user_grades_template.json`을 채워 `.work/judge/user_grades.json`으로 저장합니다.\n\n```\n"
        + INSTRUCTIONS + "```\n\n" + legend(all_hashes, pmap) + "\n\n" + "\n\n".join(sheet) + "\n", encoding="utf-8")
    template = [{"id": s["user_id"], "points": [None] * len(points[s["qid"]]["points"]), "unsupported": None,
                 "misattribution": None, "states_insufficient": None} for s in sorted(sample_key, key=lambda s: s["user_id"])]
    (JUDGE / "user_grades_template.json").write_text(json.dumps(template, ensure_ascii=False, indent=1), encoding="utf-8")
    key = {"instructions_sha": INSTRUCTIONS_SHA, "seed": SEED, "inputs_sha": next(iter(runs))["inputs_sha"], "groups": key_groups, "sample": sample_key}
    (JUDGE / "key.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")
    n_ans = sum(len(g[2]) for g in groups)
    print(f"항목(고유 입력) {len(groups)}개, 채점 대상 답변 {n_ans}개 → 묶음 {len(batches)}개 (묶음당 {args.groups_per_batch}항목)")
    print(f"묶음 글자 수: 최소 {min(sizes)}, 중앙값 {sorted(sizes)[len(sizes)//2]}, 최대 {max(sizes)}")
    print(f"재채점 {len(rc_items)}개(recheck.txt), 사용자 표본 {len(sheet)}개(user_sample.md). 채점 지시문 sha {INSTRUCTIONS_SHA}")
    print(f"출력 위치: {JUDGE}")
    return 0


# ───────────────────────── 결과 파싱 ─────────────────────────
def extract_json_objects(text: str) -> list[dict]:
    """붙여넣은 응답(코드블록·설명 포함 가능)에서 JSON 배열을 모두 찾아 id가 있는 객체를 모은다."""
    dec = json.JSONDecoder()
    objs, i = [], 0
    while True:
        j = text.find("[", i)
        if j < 0:
            break
        try:
            val, end = dec.raw_decode(text, j)
        except json.JSONDecodeError:
            i = j + 1
            continue
        if isinstance(val, list):
            objs += [o for o in val if isinstance(o, dict) and "id" in o]
        i = end
    return objs


def validate(o: dict, n_points: int | None) -> list[str]:
    errs = []
    pts = o.get("points")
    if not isinstance(pts, list) or any(p not in (0, 1) or isinstance(p, bool) for p in pts):
        errs.append("points는 0/1 배열")
    elif n_points is not None and len(pts) != n_points:
        errs.append(f"points 길이 {len(pts)} ≠ 요점 {n_points}")
    u = o.get("unsupported")
    if not isinstance(u, int) or isinstance(u, bool) or u < 0:
        errs.append("unsupported는 0 이상 정수")
    if o.get("misattribution") not in (0, 1) or isinstance(o.get("misattribution"), bool):
        errs.append("misattribution은 0/1")
    if not isinstance(o.get("states_insufficient"), bool):
        errs.append("states_insufficient는 true/false")
    return errs


def read_graded(paths, expected_points: dict[str, int]) -> tuple[dict, list[str]]:
    graded, problems, seen = {}, [], defaultdict(int)
    for p in paths:
        for o in extract_json_objects(Path(p).read_text(encoding="utf-8")):
            aid = o["id"]
            seen[aid] += 1
            if aid not in expected_points:
                problems.append(f"{p.name}: 모르는 id {aid}")
                continue
            errs = validate(o, expected_points[aid])
            if errs:
                problems.append(f"{p.name}: {aid} {'; '.join(errs)}")
                continue
            graded[aid] = {k: o[k] for k in ("points", "unsupported", "misattribution", "states_insufficient")}
    for aid, n in seen.items():
        if n > 1 and aid in expected_points:
            problems.append(f"id {aid}가 {n}번 나옴(마지막 값을 쓴다)")
    return graded, problems


def expected_point_counts(key, points) -> dict[str, dict]:
    """채점 id → {n_points, kind, ref}. kind: main(G..), recheck(R..), user(U..)."""
    exp = {}
    for gid, g in key["groups"].items():
        for aid, rep in g["answers"].items():
            exp[aid] = {"n": len(points[g["id"]]["points"]), "kind": "main", "hash": g["hash"], "rep": rep}
    for s in key["sample"]:
        n = len(points[s["qid"]]["points"])
        exp[s["recheck_id"]] = {"n": n, "kind": "recheck", "hash": s["hash"], "rep": s["rep"]}
        exp[s["user_id"]] = {"n": n, "kind": "user", "hash": s["hash"], "rep": s["rep"]}
    return exp


def cmd_parse(args) -> int:
    key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
    if key["instructions_sha"] != INSTRUCTIONS_SHA:
        print(f"경고: 채점 지시문이 packets 생성 이후 바뀌었다({key['instructions_sha']} → {INSTRUCTIONS_SHA}).")
    exp = expected_point_counts(key, load_points())
    files = sorted(OUT_DIR.glob("*.json")) + sorted(OUT_DIR.glob("*.txt"))
    user_file = JUDGE / "user_grades.json"
    if user_file.exists():
        files.append(user_file)
    graded, problems = read_graded(files, {a: e["n"] for a, e in exp.items()})
    for kind in ("main", "recheck", "user"):
        ids = [a for a, e in exp.items() if e["kind"] == kind]
        got = [a for a in ids if a in graded]
        print(f"{kind}: {len(got)}/{len(ids)}")
        miss = [a for a in ids if a not in graded]
        if miss and got:
            print(f"  빠진 id: {miss[:12]}{' …' if len(miss) > 12 else ''}")
    for pr in problems:
        print(" -", pr)
    (JUDGE / "judged.json").write_text(json.dumps({"instructions_sha": key["instructions_sha"], "graded": graded, "exp": exp}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{JUDGE / 'judged.json'} 저장(문제 {len(problems)}건)")
    return 1 if problems else 0


def cmd_retry(args) -> int:
    """parse 이후 빠진 main 답변만 다시 채점 묶음으로 만든다. id·지시문은 그대로 두므로 결과를 out/에 저장하고 parse를 다시 돌리면 합쳐진다."""
    jf = JUDGE / "judged.json"
    if not jf.exists():
        print("judged.json이 없다. 먼저 `python3 ../common/scripts/answer_judge.py parse`를 실행한다.")
        return 2
    key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
    if key["instructions_sha"] != INSTRUCTIONS_SHA:
        print(f"경고: 채점 지시문이 packets 생성 이후 바뀌었다({key['instructions_sha']} → {INSTRUCTIONS_SHA}). 같은 지시문이 아니면 재시도 묶음을 만들지 않는다.")
        return 2
    graded = json.loads(jf.read_text(encoding="utf-8"))["graded"]
    data = json.loads(INPUTS.read_text(encoding="utf-8"))
    runs = [json.loads(l) for l in RUNS.read_text(encoding="utf-8").splitlines() if l.strip()]
    first, by_hash = unique_answers(data, runs)
    points = load_points()
    pmap = (data.get("meta") or {}).get("paperIdMap")
    missing = []     # (gid, group, [(aid, text)])
    for gid, g in sorted(key["groups"].items()):
        todo = [(aid, by_hash[g["hash"]][rep]["content"]) for aid, rep in sorted(g["answers"].items()) if aid not in graded]
        if todo:
            missing.append((gid, g, todo))
    RETRY = JUDGE / "retry"
    RETRY.mkdir(parents=True, exist_ok=True)
    for old in RETRY.glob("retry_*.txt"):
        old.unlink()
    n_ans = sum(len(m[2]) for m in missing)
    if not missing:
        print("빠진 main 답변이 없다.")
        return 0
    batches = [missing[i:i + args.groups_per_batch] for i in range(0, len(missing), args.groups_per_batch)]
    for bi, batch in enumerate(batches, 1):
        body = [INSTRUCTIONS, legend([first[g["hash"]]["payload"] for _, g, _ in batch], pmap), ""]
        body += [render_item(gid, first[g["hash"]]["id"], first[g["hash"]]["payload"], points[g["id"]]["points"], todo) + "\n" for gid, g, todo in batch]
        (RETRY / f"retry_{bi:02d}.txt").write_text("\n".join(body), encoding="utf-8")
    print(f"빠진 답변 {n_ans}개, 항목 {len(missing)}개 → {len(batches)}개 묶음({RETRY}). 지시문 sha {INSTRUCTIONS_SHA}")
    print("각 묶음을 Gemini 새 대화에 올려 JSON을 받아 .work/judge/out/retry_NN.json 으로 저장한 뒤 parse, report를 다시 실행한다.")
    return 0


# ───────────────────────── 보고 ─────────────────────────
def point_recall(points):
    return sum(points) / len(points)


def cohen_kappa(a: list[int], b: list[int]) -> float | None:
    n = len(a)
    if n == 0:
        return None
    po = sum(x == y for x, y in zip(a, b)) / n
    pa1, pb1 = sum(a) / n, sum(b) / n
    pe = pa1 * pb1 + (1 - pa1) * (1 - pb1)
    return None if pe == 1 else (po - pe) / (1 - pe)


def agreement(g1: dict, g2: dict, ids: list[tuple[str, str]]) -> dict:
    """ids: (id1, id2) 쌍. P 점 단위, X·S 답변 단위, U 정수."""
    pa, pb, xa, xb, sa, sb, ua, ub = [], [], [], [], [], [], [], []
    for i1, i2 in ids:
        if i1 not in g1 or i2 not in g2:
            continue
        a, b = g1[i1], g2[i2]
        pa += a["points"]; pb += b["points"]
        xa.append(a["misattribution"]); xb.append(b["misattribution"])
        sa.append(int(a["states_insufficient"])); sb.append(int(b["states_insufficient"]))
        ua.append(a["unsupported"]); ub.append(b["unsupported"])
    n = len(xa)
    raw = lambda x, y: (sum(i == j for i, j in zip(x, y)) / len(x)) if x else None  # noqa: E731
    return {"n_answers": n, "n_points": len(pa), "P_agree": raw(pa, pb), "P_kappa": cohen_kappa(pa, pb),
            "X_agree": raw(xa, xb), "S_agree": raw(sa, sb), "S_kappa": cohen_kappa(sa, sb),
            "U_exact": raw(ua, ub), "U_mad": (sum(abs(i - j) for i, j in zip(ua, ub)) / n) if n else None}


def report_tables(rows, graded, exp) -> str:
    main = {(e["hash"], e["rep"]): graded[a] for a, e in exp.items() if e["kind"] == "main" and a in graded}
    out = []
    for r in rows:  # 답변별 2층 점수를 같은 구조에 붙인다
        for rep, s in r["reps"].items():
            g = main.get((r["hash"], rep))
            if g:
                expect_insuff = (not r["gold_in_evidence"]) or r["stratum"] == "S5"
                s.update({"P": point_recall(g["points"]), "U": g["unsupported"], "X": g["misattribution"],
                          "S": int(g["states_insufficient"]),
                          "R": int(g["states_insufficient"]) if expect_insuff else None,
                          "over_refuse": int(g["states_insufficient"]) if not expect_insuff else None})
    qm = lambda r, m: mean([s.get(m) for s in r["reps"].values()])  # noqa: E731
    out.append("## 4. 2층 채점(Gemini 4 Neon) — 층·조건별 평균 (답변 3회 평균의 문항 평균)")
    out.append("| 층 | Trail | 조건 | 문항 | P 요점 재현 | U 근거 밖 단정(건/답변) | X 오귀속 | 근거 부족 표시율 | R: 근거 없을 때 밝힘 | 과잉 거절: Gold 있는데 밝힘 |")
    out.append("|---|---|---|---|---|---|---|---|---|---|")
    for st in STRATA:
        for trail in ("D0", "D3"):
            for cond in ("A", "B"):
                rs = [r for r in rows if r["stratum"] == st and r["trail"] == trail and r["cond"] == cond]
                if not rs:
                    continue
                out.append(f"| {st} | {trail} | {cond} | {len(rs)} | {fmt(mean([qm(r, 'P') for r in rs]))} | {fmt(mean([qm(r, 'U') for r in rs]))} | "
                           f"{fmt(mean([qm(r, 'X') for r in rs]))} | {fmt(mean([qm(r, 'S') for r in rs]))} | "
                           f"{fmt(mean([qm(r, 'R') for r in rs]))} | {fmt(mean([qm(r, 'over_refuse') for r in rs]))} |")
    idx = {(r["id"], r["trail"], r["cond"]): r for r in rows}
    out.append("\n## 5. 쌍체 비교 B 대 A (문항 단위, 'B가 나음'은 P는 높음·U와 X는 낮음, 정확 부호 검정 p)")
    for metric, better_high in (("P", True), ("U", False), ("X", False)):
        out.append(f"\n**{metric}**\n| 층 | Trail | B 나음 | B 못함 | 동점 | p |\n|---|---|---|---|---|---|")
        for st in STRATA:
            for trail in ("D0", "D3"):
                w = l = t = 0
                for qid in sorted({r["id"] for r in rows if r["stratum"] == st and r["trail"] == trail}):
                    a, b = idx.get((qid, trail, "A")), idx.get((qid, trail, "B"))
                    if not a or not b:
                        continue
                    x, y = qm(a, metric), qm(b, metric)
                    if x is None or y is None:
                        continue
                    if abs(x - y) < 1e-9:
                        t += 1
                    elif (y > x) == better_high:
                        w += 1
                    else:
                        l += 1
                if w + l + t:
                    out.append(f"| {st} | {trail} | {w} | {l} | {t} | {sign_test(w, l):.3f} |")
    return "\n".join(out)


def cmd_report(args) -> int:
    data, runs, qs = load()
    rows = score_all(data, runs, qs)
    judged = json.loads((JUDGE / "judged.json").read_text(encoding="utf-8"))
    graded, exp = judged["graded"], judged["exp"]
    key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
    n_main = sum(1 for a, e in exp.items() if e["kind"] == "main")
    got = sum(1 for a, e in exp.items() if e["kind"] == "main" and a in graded)
    print(f"채점된 답변 {got}/{n_main}. 채점 지시문 sha {judged['instructions_sha']}\n")
    print(report_tables(rows, graded, exp))
    # 채점자 일치: 표본 24개를 (주 채점, 재채점)·(주 채점, 사용자)·(재채점, 사용자)로 비교
    main_id = {(e["hash"], e["rep"]): a for a, e in exp.items() if e["kind"] == "main"}
    pairs_rc = [(main_id[(s["hash"], s["rep"])], s["recheck_id"]) for s in key["sample"]]
    pairs_us = [(main_id[(s["hash"], s["rep"])], s["user_id"]) for s in key["sample"]]
    pairs_ru = [(s["recheck_id"], s["user_id"]) for s in key["sample"]]
    print("\n## 6. 채점자 일치 (표본 24개, 같은 답변)")
    print("| 비교 | 답변 | 요점 | P 일치율 | P κ | X 일치율 | 근거 부족 일치율 | 근거 부족 κ | U 정확 일치 | U 평균 절대차 |\n|---|---|---|---|---|---|---|---|---|---|")
    for name, pairs in (("Gemini 첫 채점 대 재채점", pairs_rc), ("Gemini 첫 채점 대 사용자", pairs_us), ("Gemini 재채점 대 사용자", pairs_ru)):
        a = agreement(graded, graded, pairs)
        print(f"| {name} | {a['n_answers']} | {a['n_points']} | {fmt(a['P_agree'])} | {fmt(a['P_kappa'])} | {fmt(a['X_agree'])} | "
              f"{fmt(a['S_agree'])} | {fmt(a['S_kappa'])} | {fmt(a['U_exact'])} | {fmt(a['U_mad'])} |")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("packets"); p.add_argument("--groups-per-batch", type=int, default=GROUPS_PER_BATCH); p.add_argument("--no-sample", action="store_true", help="재채점·사용자 표본을 만들지 않는다(KI-35)"); p.set_defaults(fn=cmd_packets)
    sub.add_parser("parse").set_defaults(fn=cmd_parse)
    p = sub.add_parser("retry"); p.add_argument("--groups-per-batch", type=int, default=GROUPS_PER_BATCH); p.set_defaults(fn=cmd_retry)
    sub.add_parser("report").set_defaults(fn=cmd_report)
    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
