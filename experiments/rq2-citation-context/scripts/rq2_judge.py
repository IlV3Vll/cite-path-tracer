"""RQ2 채점 도구: Gemini 채점 묶음(P·U·X는 E3 지시문, CC는 별도 지시문), 사용자 표본, 결정적 점수, 보고, 오귀속 확인 묶음.

E3의 answer_judge.py와 같은 흐름이지만 RQ2 입력(.work/rq2/p0)과 `rq2_questions.json`을 쓴다. 지시문은 바꾸지 않는다:
P·U·X·근거 부족 → answer_judge.INSTRUCTIONS(sha 6d9189e76d92), CC → rq2_cc_instructions.CC_INSTRUCTIONS(sha 5d0322715522).
E3·KI-35 묶음과 다른 점: 항목마다 `[질문이 가리키는 현재 논문]` 줄을 넣는다(RQ2_PROTOCOL §4, 지시문 본문은 그대로).

실행은 ANSWER_WORK=rq2-citation-context/.work/rq2/p0 에서 한다(answer_inputs.json, answer_runs.jsonl이 거기 있어야 한다).
  1) python3 scripts/rq2_judge.py packets   → .work/rq2/p0/judge/ 에 batch_NN.txt(P·U·X), cc_batch_NN.txt(CC), user_sample.md, 템플릿, key.json
  2) Gemini 새 대화마다 묶음 하나씩 올려 JSON 응답을 judge/out/ 에 저장(batch_NN.json, cc_batch_NN.json). 사용자는 user_sample.md를 채점해
     judge/user_grades.json, judge/user_cc_grades.json 으로 저장
  3) python3 scripts/rq2_judge.py parse     → 형식 검증, 빠진 id 목록, judged.json
  3b) python3 scripts/rq2_judge.py retry    → 빠진 답변만 다시 채점할 묶음(retry/retry_NN.txt, cc_retry_NN.txt). 결과는 out/retry_NN.json, out/cc_retry_NN.json
  4) python3 scripts/rq2_judge.py xcheck    → Gemini X=1 답변 전부 + X=0 표본을 조건 숨겨 사용자 확인 묶음(xcheck.md)
  5) python3 scripts/rq2_judge.py report    → 결정적 점수, 조건·부분집합별 표, 쌍 비교, CC, 채점자 일치, 오귀속 확인 대조
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))
from answer_run import CITE_GROUP, INPUTS, RUNS, WORK, parse_citations  # noqa: E402
from answer_judge import (INSTRUCTIONS, INSTRUCTIONS_SHA, PAPER_NAMES, cohen_kappa, evidence_text,  # noqa: E402
                          extract_json_objects, legend, unique_answers, validate)
from answer_score import fmt, mean, sign_test  # noqa: E402
from rq2_cc_instructions import CC_INSTRUCTIONS, CC_INSTRUCTIONS_SHA  # noqa: E402

QUESTIONS = HERE / "data" / "rq2_questions.json"
JUDGE = WORK / "judge"
OUT_DIR = JUDGE / "out"
SEED = 20261122
CONDS = ["A0", "A", "B", "C", "CO"]
GROUPS_PER_BATCH = 8
SAMPLE_PER_COND = 3        # 사용자 P·U·X 표본 15 = 5조건 × 3
CC_SAMPLE_PER_COND = 2     # 그 중 CC도 채점하는 10개(사용자 결정 2026-11-21: CC는 10개만) = 5조건 × 2
N_X0_PER_COND = 3          # 오귀속 확인: Gemini X=0 답변 표본 = 조건마다 3개(15개, 프로토콜 §4 최소 10을 조건별로 채움)
ANY_HIT_FALLBACK = ["R01", "R02", "R03", "R06", "R07", "R09", "R10"]
ALL_HIT_FALLBACK = ["R02", "R07"]


# ───────────────────────── 준비 ─────────────────────────
def load_questions() -> dict[str, dict]:
    return {q["id"]: q for q in json.loads(QUESTIONS.read_text(encoding="utf-8"))["questions"]}


def load_data():
    data = json.loads(INPUTS.read_text(encoding="utf-8"))
    runs = [json.loads(l) for l in RUNS.read_text(encoding="utf-8").splitlines() if l.strip()]
    return data, runs


def current_line(q: dict) -> str:
    k = q["citing"]
    return f"[질문이 가리키는 현재 논문] {k} = {PAPER_NAMES[k]}"


def render(item_id: str, q: dict, payload: dict, answers: list[tuple[str, str]], with_points: bool) -> str:
    lines = [f"### 항목 {item_id}", current_line(q), f"[질문] {payload['question']}"]
    if with_points:
        lines.append("[필수 요점]")
        lines += [f"{i}. {p['text']}" for i, p in enumerate(q["points"], 1)]
    lines += ["[제공된 근거]", evidence_text(payload)]
    for aid, text in answers:
        lines += [f"[답변 {aid}]", text.strip(), f"[/답변 {aid}]"]
    return "\n".join(lines)


def citation_instances(text: str) -> list[dict]:
    """근거 표시를 ID 단위로 등장 순서대로(중복 포함) 나열한다. at: 표시 바로 앞 글자 일부(사용자가 위치를 알아보도록)."""
    out = []
    for m in CITE_GROUP.finditer(text):
        before = re.sub(r"\s+", " ", text[max(0, m.start() - 40):m.start()]).strip()
        for cid in parse_citations(m.group(0))[0]:
            out.append({"ref": cid, "at": "…" + before})
    return out


def pick_sample(items_by_cond: dict[str, list[tuple[str, str]]], rng: random.Random) -> list[dict]:
    """조건마다 서로 다른 문항 SAMPLE_PER_COND개(전체에서 같은 문항이 덜 겹치게), 문항마다 반복 하나. 조건마다 CC 대상 CC_SAMPLE_PER_COND개."""
    used: Counter = Counter()
    sample = []
    conds = CONDS[:]
    rng.shuffle(conds)
    for cond in conds:
        cands = sorted(items_by_cond[cond], key=lambda c: (used[c[0]], rng.random()))[:SAMPLE_PER_COND]
        picks = [(qid, h) for qid, h in cands]
        cc_idx = set(rng.sample(range(len(picks)), min(CC_SAMPLE_PER_COND, len(picks))))
        for i, (qid, h) in enumerate(picks):
            used[qid] += 1
            sample.append({"qid": qid, "cond": cond, "hash": h, "rep": rng.choice([1, 2, 3]), "cc": i in cc_idx})
    return sample


def build_groups(data, runs, rng):
    first, by_hash = unique_answers(data, runs)
    hashes = sorted(first)
    rng.shuffle(hashes)
    groups = []
    for n, h in enumerate(hashes, 1):
        reps = sorted(by_hash[h])
        order = reps[:]
        rng.shuffle(order)
        groups.append({"n": n, "hash": h, "item": first[h], "order": order, "by_rep": by_hash[h]})
    return first, by_hash, groups


def batch_text(kind: str, items: list[tuple[str, str]], legend_text: str) -> str:
    instr = INSTRUCTIONS if kind == "main" else CC_INSTRUCTIONS
    return "\n".join([instr, legend_text, ""] + [t + "\n" for _, t in items])


def cmd_packets(args) -> int:
    qs = load_questions()
    data, runs = load_data()
    pmap = (data.get("meta") or {}).get("paperIdMap")
    rng = random.Random(SEED)
    JUDGE.mkdir(parents=True, exist_ok=True)
    first, by_hash, groups = build_groups(data, runs, rng)
    key_groups, main_items, cc_items = {}, [], []
    for g in groups:
        it = g["item"]
        q = qs[it["id"]]
        aid_map = {f"{g['n']:03d}.{k}": rep for k, rep in enumerate(g["order"], 1)}
        key_groups[f"{g['n']:03d}"] = {"hash": g["hash"], "id": it["id"], "answers": aid_map}
        ans_main = [(f"G{a}", g["by_rep"][rep]["content"]) for a, rep in aid_map.items()]
        ans_cc = [(f"C{a}", g["by_rep"][rep]["content"]) for a, rep in aid_map.items()]
        main_items.append((it, render(f"G{g['n']:03d}", q, it["payload"], ans_main, True)))
        cc_items.append((it, render(f"C{g['n']:03d}", q, it["payload"], ans_cc, False)))
    sizes = {}
    for kind, items, prefix in (("main", main_items, "batch"), ("cc", cc_items, "cc_batch")):
        batches = [items[i:i + args.groups_per_batch] for i in range(0, len(items), args.groups_per_batch)]
        for bi, b in enumerate(batches, 1):
            text = batch_text(kind, [(None, t) for _, t in b], legend([it["payload"] for it, _ in b], pmap))
            (JUDGE / f"{prefix}_{bi:02d}.txt").write_text(text, encoding="utf-8")
            sizes.setdefault(kind, []).append(len(text))
    # 사용자 표본
    items_by_cond = defaultdict(list)
    for it in data["items"]:
        items_by_cond[it["cond"]].append((it["id"], it["payloadHash"]))
    sample = pick_sample(items_by_cond, rng)
    order = list(range(len(sample)))
    rng.shuffle(order)
    sheet, sample_key, template, cc_template = [], [], [], []
    for pos, idx in enumerate(order, 1):
        s = sample[idx]
        it = first[s["hash"]]
        q = qs[s["qid"]]
        uid = f"U{pos:02d}.1"
        text = by_hash[s["hash"]][s["rep"]]["content"]
        block = render(f"U{pos:02d}", q, it["payload"], [(uid, text)], True)
        if s["cc"]:
            inst = citation_instances(text)
            block += "\n[근거 표시 채점 대상 — 위 CC 기준으로 아래 표시마다 ok(1/0)를 `user_cc_grades.json`에 적습니다]\n" + \
                "\n".join(f"{i}. {c['ref']}  ({c['at']})" for i, c in enumerate(inst, 1))
            cc_template.append({"id": uid, "citations": [{"ref": c["ref"], "ok": None} for c in inst]})
        sheet.append(block)
        template.append({"id": uid, "points": [None] * len(q["points"]), "unsupported": None, "misattribution": None, "states_insufficient": None})
        sample_key.append({"user_id": uid, **s})
    leg = legend([first[s["hash"]]["payload"] for s in sample], pmap)
    (JUDGE / "user_sample.md").write_text(
        f"# RQ2 사용자 채점 표본 ({len(sample)}개, 조건 숨김)\n\n"
        "모든 항목을 아래 지시문 1로 채점해 `user_grades_template.json`을 채워 `.work/rq2/p0/judge/user_grades.json`으로 저장합니다. "
        f"\"[근거 표시 채점 대상]\"이 붙은 항목({len(cc_template)}개)은 지시문 2로 근거 표시마다 ok를 `user_cc_grades_template.json`에 채워 `user_cc_grades.json`으로 저장합니다.\n\n"
        "## 지시문 1 (P·U·X·근거 부족)\n\n```\n" + INSTRUCTIONS + "```\n\n## 지시문 2 (CC, 근거 표시)\n\n```\n" + CC_INSTRUCTIONS + "```\n\n"
        + leg + "\n\n" + "\n\n".join(sheet) + "\n", encoding="utf-8")
    (JUDGE / "user_grades_template.json").write_text(json.dumps(sorted(template, key=lambda t: t["id"]), ensure_ascii=False, indent=1), encoding="utf-8")
    (JUDGE / "user_cc_grades_template.json").write_text(json.dumps(sorted(cc_template, key=lambda t: t["id"]), ensure_ascii=False, indent=1), encoding="utf-8")
    key = {"instructions_sha": INSTRUCTIONS_SHA, "cc_sha": CC_INSTRUCTIONS_SHA, "seed": SEED, "inputs_sha": runs[0]["inputs_sha"],
           "groups": key_groups, "sample": sample_key}
    (JUDGE / "key.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")
    n_ans = sum(len(g["order"]) for g in groups)
    print(f"항목(고유 입력) {len(groups)}개, 채점 대상 답변 {n_ans}개. P·U·X 묶음 {len(sizes['main'])}개, CC 묶음 {len(sizes['cc'])}개(묶음당 {args.groups_per_batch}항목)")
    for k, v in sizes.items():
        print(f"  {k} 묶음 글자 수: 최소 {min(v)}, 중앙값 {sorted(v)[len(v)//2]}, 최대 {max(v)}")
    print(f"사용자 표본 {len(sample)}개(CC {len(cc_template)}개). 지시문 sha: P·U·X {INSTRUCTIONS_SHA}, CC {CC_INSTRUCTIONS_SHA}. 출력 위치: {JUDGE}")
    return 0


# ───────────────────────── 결과 파싱 ─────────────────────────
def validate_cc(o: dict, expected_refs: set[str]) -> list[str]:
    errs = []
    cs = o.get("citations")
    if not isinstance(cs, list) or any(not isinstance(c, dict) or c.get("ok") not in (0, 1) or isinstance(c.get("ok"), bool) or not isinstance(c.get("ref"), str) for c in cs):
        return ["citations는 {ref, ok(0/1)} 배열"]
    got = {c["ref"] for c in cs}
    if got != expected_refs:
        errs.append(f"ref 불일치(빠짐 {sorted(expected_refs - got)}, 지어냄 {sorted(got - expected_refs)})")
    return errs


def read_files(paths, check):
    graded, problems, seen = {}, [], Counter()
    for p in paths:
        for o in extract_json_objects(Path(p).read_text(encoding="utf-8")):
            aid = o["id"]
            seen[aid] += 1
            errs = check(o)
            if errs is None:
                problems.append(f"{Path(p).name}: 모르는 id {aid}")
            elif errs:
                problems.append(f"{Path(p).name}: {aid} {'; '.join(errs)}")
            else:
                graded[aid] = o
    problems += [f"id {a}가 {n}번 나옴(마지막 값을 쓴다)" for a, n in seen.items() if n > 1]
    return graded, problems


def expectations(key, data, runs, qs):
    """id → {kind, qid, hash, rep, n_points|refs}."""
    by_hash = defaultdict(dict)
    for r in runs:
        by_hash[r["hash"]][r["rep"]] = r
    exp = {}
    for gid, g in key["groups"].items():
        npts = len(qs[g["id"]]["points"])
        for a, rep in g["answers"].items():
            refs = set(parse_citations(by_hash[g["hash"]][rep]["content"])[0])
            exp[f"G{a}"] = {"kind": "main", "qid": g["id"], "hash": g["hash"], "rep": rep, "n": npts}
            exp[f"C{a}"] = {"kind": "cc", "qid": g["id"], "hash": g["hash"], "rep": rep, "refs": sorted(refs)}
    for s in key["sample"]:
        text = by_hash[s["hash"]][s["rep"]]["content"]
        exp[s["user_id"]] = {"kind": "user", "qid": s["qid"], "hash": s["hash"], "rep": s["rep"], "n": len(qs[s["qid"]]["points"]),
                             "refs": sorted(set(parse_citations(text)[0])), "cc": s["cc"], "cond": s["cond"]}
    return exp


def main_check(exp, kinds):
    def check(o):
        e = exp.get(o["id"])
        if not e or e["kind"] not in kinds:
            return None
        si = o.get("states_insufficient")
        if si in (0, 1) and not isinstance(si, bool):   # 0/1로 적은 응답(예: 사용자 U03.1 states_insufficient=0)은 false/true로 읽는다
            o["states_insufficient"] = bool(si)
        return validate(o, e["n"])
    return check


def cc_check(exp, kinds):
    def check(o):
        e = exp.get(o["id"])
        if not e or e["kind"] not in kinds or (e["kind"] == "user" and not e.get("cc")):
            return None
        return validate_cc(o, set(e["refs"]))
    return check


def cmd_parse(args) -> int:
    qs = load_questions()
    data, runs = load_data()
    key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
    for name, cur, was in (("P·U·X", INSTRUCTIONS_SHA, key["instructions_sha"]), ("CC", CC_INSTRUCTIONS_SHA, key["cc_sha"])):
        if cur != was:
            print(f"경고: {name} 지시문이 packets 생성 이후 바뀌었다({was} → {cur}).")
    exp = expectations(key, data, runs, qs)
    main_files = sorted(OUT_DIR.glob("batch_*")) + sorted(OUT_DIR.glob("retry_*"))
    cc_files = sorted(OUT_DIR.glob("cc_batch_*")) + sorted(OUT_DIR.glob("cc_retry_*"))
    g_main, p1 = read_files(main_files, main_check(exp, {"main"}))
    g_cc, p2 = read_files(cc_files, cc_check(exp, {"cc"}))
    g_user, p3 = read_files([f for f in [JUDGE / "user_grades.json"] if f.exists()], main_check(exp, {"user"}))
    g_ucc, p4 = read_files([f for f in [JUDGE / "user_cc_grades.json"] if f.exists()], cc_check(exp, {"user"}))
    problems = p1 + p2 + p3 + p4
    for name, ids, got in (("P·U·X 주 채점", [a for a, e in exp.items() if e["kind"] == "main"], g_main),
                           ("CC 주 채점", [a for a, e in exp.items() if e["kind"] == "cc"], g_cc),
                           ("사용자 P·U·X", [a for a, e in exp.items() if e["kind"] == "user"], g_user),
                           ("사용자 CC", [a for a, e in exp.items() if e["kind"] == "user" and e["cc"]], g_ucc)):
        miss = [a for a in ids if a not in got]
        print(f"{name}: {len(ids) - len(miss)}/{len(ids)}" + (f"  빠진 id: {miss[:10]}{' …' if len(miss) > 10 else ''}" if miss and len(miss) < len(ids) else ""))
    for pr in problems:
        print(" -", pr)
    slim = lambda g, ks: {a: {k: o[k] for k in ks} for a, o in g.items()}  # noqa: E731
    pux = ("points", "unsupported", "misattribution", "states_insufficient")
    (JUDGE / "judged.json").write_text(json.dumps({"instructions_sha": key["instructions_sha"], "cc_sha": key["cc_sha"], "exp": exp,
                                                   "main": slim(g_main, pux), "cc": slim(g_cc, ("citations",)),
                                                   "user": slim(g_user, pux), "user_cc": slim(g_ucc, ("citations",))}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{JUDGE / 'judged.json'} 저장(문제 {len(problems)}건)")
    return 1 if problems else 0


def cmd_retry(args) -> int:
    jf = JUDGE / "judged.json"
    if not jf.exists():
        print("judged.json이 없다. 먼저 `python3 scripts/rq2_judge.py parse`를 실행한다.")
        return 2
    qs = load_questions()
    data, runs = load_data()
    pmap = (data.get("meta") or {}).get("paperIdMap")
    key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
    if key["instructions_sha"] != INSTRUCTIONS_SHA or key["cc_sha"] != CC_INSTRUCTIONS_SHA:
        print("지시문이 packets 생성 이후 바뀌었다. 재시도 묶음을 만들지 않는다.")
        return 2
    j = json.loads(jf.read_text(encoding="utf-8"))
    first, by_hash = unique_answers(data, runs)
    R = JUDGE / "retry"
    R.mkdir(parents=True, exist_ok=True)
    for old in list(R.glob("retry_*.txt")) + list(R.glob("cc_retry_*.txt")):
        old.unlink()
    total = 0
    for kind, prefix, done in (("main", "retry", j["main"]), ("cc", "cc_retry", j["cc"])):
        miss = []
        for gid, g in sorted(key["groups"].items()):
            lett = "G" if kind == "main" else "C"
            todo = [(f"{lett}{a}", by_hash[g["hash"]][rep]["content"]) for a, rep in sorted(g["answers"].items()) if f"{lett}{a}" not in done]
            if todo:
                miss.append((f"{lett}{gid}", g, todo))
        total += sum(len(m[2]) for m in miss)
        batches = [miss[i:i + args.groups_per_batch] for i in range(0, len(miss), args.groups_per_batch)]
        for bi, b in enumerate(batches, 1):
            items = [(None, render(gid, qs[g["id"]], first[g["hash"]]["payload"], todo, kind == "main") + "\n") for gid, g, todo in b]
            (R / f"{prefix}_{bi:02d}.txt").write_text(batch_text(kind, items, legend([first[g["hash"]]["payload"] for _, g, _ in b], pmap)), encoding="utf-8")
        print(f"{kind}: 빠진 답변 {sum(len(m[2]) for m in miss)}개 → 묶음 {len(batches)}개")
    if not total:
        print("빠진 답변이 없다.")
    else:
        print(f"{R}의 묶음을 Gemini 새 대화에 올려 결과를 out/retry_NN.json, out/cc_retry_NN.json 으로 저장한 뒤 parse를 다시 실행한다.")
    return 0


# ───────────────────────── 결정적 점수 ─────────────────────────
def det_score(content: str, payload: dict, q: dict, pmap: dict) -> dict:
    inv = {v: k for k, v in pmap.items()}
    id2chunk = {e["evidenceId"]: f"{inv.get(e['paperId'], e['paperId'])}:{e['chunkId']}" for e in payload["evidence"]}
    ids, _ = parse_citations(content)
    uniq = list(dict.fromkeys(ids))
    valid = [c for c in uniq if c in id2chunk]
    chunks = {id2chunk[c] for c in valid}
    gcur = {f"{q['citing']}:{c}" for c in q["gold_current"]}
    gcit = {f"{q['cited']}:{c}" for c in q["gold_cited"]}
    cit_in = bool(gcit & set(id2chunk.values()))
    return {"n_cited": len(uniq), "n_cite_inst": len(ids), "n_invalid": len(uniq) - len(valid),
            "D1": (len(valid) / len(uniq)) if uniq else None,
            "D2cur": 1.0 if gcur & chunks else 0.0,
            "cit_in_evidence": cit_in, "D2cit": ((1.0 if gcit & chunks else 0.0) if cit_in else None)}


def build_rows(data, runs, qs):
    """(문항, 조건) 행. reps: rep → 답변 점수."""
    pmap = data["meta"]["paperIdMap"]
    by = {(r["hash"], r["rep"]): r for r in runs}
    rows = []
    for it in data["items"]:
        q = qs[it["id"]]
        reps = {}
        for rep in (1, 2, 3):
            r = by.get((it["payloadHash"], rep))
            if r:
                reps[rep] = det_score(r["content"], it["payload"], q, pmap)
        rows.append({"id": it["id"], "cond": it["cond"], "hash": it["payloadHash"], "reps": reps, "q": q,
                     "cit_in_evidence": any(s["cit_in_evidence"] for s in reps.values())})
    return rows


def attach_judged(rows, j):
    main = {(e["hash"], e["rep"]): j["main"][a] for a, e in j["exp"].items() if e["kind"] == "main" and a in j["main"]}
    cc = {(e["hash"], e["rep"]): j["cc"][a] for a, e in j["exp"].items() if e["kind"] == "cc" and a in j["cc"]}
    for r in rows:
        tags = [p["tag"] for p in r["q"]["points"]]
        for rep, s in r["reps"].items():
            g = main.get((r["hash"], rep))
            if g:
                pts = g["points"]
                pa = [x for x, t in zip(pts, tags) if t == "a"]
                pb = [x for x, t in zip(pts, tags) if t == "b"]
                s.update({"P": mean(pts), "Pa": mean(pa), "Pb": mean(pb), "U": g["unsupported"], "X": g["misattribution"],
                          "S": int(g["states_insufficient"]),
                          "R": int(g["states_insufficient"]) if not r["cit_in_evidence"] else None,
                          "over": int(g["states_insufficient"]) if r["cit_in_evidence"] else None})
            c = cc.get((r["hash"], rep))
            if c:
                ok = sum(x["ok"] for x in c["citations"])
                s.update({"cc_ok": ok, "cc_n": len(c["citations"])})


def qmean(r, m):
    return mean([s.get(m) for s in r["reps"].values()])


def cc_rate(rows):
    ok = sum(s.get("cc_ok", 0) for r in rows for s in r["reps"].values() if "cc_n" in s)
    n = sum(s.get("cc_n", 0) for r in rows for s in r["reps"].values() if "cc_n" in s)
    return (ok / n) if n else None, n


def load_hit_sets(data):
    path = (data.get("meta") or {}).get("cResults")
    anyhit, allhit = ANY_HIT_FALLBACK, ALL_HIT_FALLBACK
    try:
        p = Path(path) if path and Path(path).is_absolute() else HERE / (path or "")
        res = json.loads(p.read_text(encoding="utf-8"))
        rows = res["rows"] if isinstance(res, dict) else res
        anyhit = sorted(r["id"] for r in rows if r.get("hitAny"))
        allhit = sorted(r["id"] for r in rows if r.get("hitAll"))
    except Exception:  # noqa: BLE001 - 파일이 없으면 프로토콜에 고정한 값을 쓴다
        pass
    return anyhit, allhit


def report_det(rows, anyhit, allhit) -> str:
    out = ["## 1. 결정적 점수 (조건별, 문항 평균의 평균)", "| 조건 | 문항 | 인용 수/답변 | D1 인용 유효 | D2cur 현재 Gold 인용 | 인용 대상 Gold가 근거에 있는 문항 | D2cit 그 문항에서 인용 대상 Gold 인용 |", "|---|---|---|---|---|---|---|"]
    for c in CONDS:
        rs = [r for r in rows if r["cond"] == c]
        d2c = [qmean(r, "D2cit") for r in rs if r["cit_in_evidence"]]
        out.append(f"| {c} | {len(rs)} | {fmt(mean([qmean(r, 'n_cited') for r in rs]))} | {fmt(mean([qmean(r, 'D1') for r in rs]))} | "
                   f"{fmt(mean([qmean(r, 'D2cur') for r in rs]))} | {len(d2c)} | {fmt(mean(d2c))} |")
    out.append(f"\nC 조건에서 인용 대상 Gold가 근거에 들어온 문항(전부 아니라 하나 이상): {sorted(r['id'] for r in rows if r['cond'] == 'C' and r['cit_in_evidence'])}  (사전 등록 일부 이상 hit {anyhit}, 전부 hit {allhit})")
    return "\n".join(out)


def subset_table(rows, ids, title, metrics) -> str:
    out = [f"\n{title} (문항 {len(ids)}개: {', '.join(ids)})", "| 조건 | " + " | ".join(m[1] for m in metrics) + " |", "|---|" + "---|" * len(metrics)]
    for c in CONDS:
        rs = [r for r in rows if r["cond"] == c and r["id"] in ids]
        cells = []
        for m, _ in metrics:
            if m == "CC":
                rate, n = cc_rate(rs)
                cells.append(f"{fmt(rate)} (n={n})")
            else:
                cells.append(fmt(mean([qmean(r, m) for r in rs])))
        out.append(f"| {c} | " + " | ".join(cells) + " |")
    return "\n".join(out)


METRICS = [("P", "P 전체"), ("Pa", "Pa (현재 논문)"), ("Pb", "Pb (인용 대상)"), ("U", "U 근거 밖 단정"), ("X", "X 오귀속"), ("S", "근거 부족 표시율"), ("R", "R: 인용 대상 Gold 없을 때 밝힘"), ("CC", "CC 맞은 인용/전체")]


def paired_table(rows, ids, pairs) -> str:
    idx = {(r["id"], r["cond"]): r for r in rows}
    out = ["\n| 비교(오른쪽 − 왼쪽) | 지표 | 문항 | 오른쪽이 나음 | 못함 | 동점 | 부호검정 p(기술) |", "|---|---|---|---|---|---|---|"]
    for a, b in pairs:
        for m, better_high in (("P", True), ("Pb", True), ("U", False), ("X", False)):
            w = l = t = 0
            for qid in ids:
                if (a, b) == ("B", "CO") and qid == "R08":
                    continue     # R08의 B와 CO는 같은 답변을 공유한다
                ra, rb = idx.get((qid, a)), idx.get((qid, b))
                if not ra or not rb:
                    continue
                x, y = qmean(ra, m), qmean(rb, m)
                if x is None or y is None:
                    continue
                if abs(x - y) < 1e-9:
                    t += 1
                elif (y > x) == better_high:
                    w += 1
                else:
                    l += 1
            if w + l + t:
                out.append(f"| {a} → {b} | {m} | {w + l + t} | {w} | {l} | {t} | {sign_test(w, l):.3f} |")
    return "\n".join(out)


def per_question_table(rows, ids, m="P") -> str:
    out = [f"\n문항별 {m} (3회 평균)", "| 문항 | " + " | ".join(CONDS) + " |", "|---|" + "---|" * len(CONDS)]
    idx = {(r["id"], r["cond"]): r for r in rows}
    for qid in ids:
        out.append(f"| {qid} | " + " | ".join(fmt(qmean(idx[(qid, c)], m)) if (qid, c) in idx else "-" for c in CONDS) + " |")
    return "\n".join(out)


def agreement_section(j, key) -> str:
    out = ["\n## 채점자 일치 (사용자 표본, 같은 답변)"]
    main_id = {(e["hash"], e["rep"]): a for a, e in j["exp"].items() if e["kind"] == "main"}
    cc_id = {(e["hash"], e["rep"]): a for a, e in j["exp"].items() if e["kind"] == "cc"}
    pa, pb, xa, xb, sa, sb, ua, ub, n = [], [], [], [], [], [], [], [], 0
    for s in key["sample"]:
        g, u = j["main"].get(main_id[(s["hash"], s["rep"])]), j["user"].get(s["user_id"])
        if not g or not u:
            continue
        n += 1
        pa += g["points"]; pb += u["points"]
        xa.append(g["misattribution"]); xb.append(u["misattribution"])
        sa.append(int(g["states_insufficient"])); sb.append(int(u["states_insufficient"]))
        ua.append(g["unsupported"]); ub.append(u["unsupported"])
    if n:
        eq = lambda x, y: sum(i == k for i, k in zip(x, y)) / len(x)  # noqa: E731
        out.append(f"- P·U·X (Gemini 첫 채점 대 사용자, 답변 {n}개·요점 {len(pa)}개): P 일치 {fmt(eq(pa, pb))} κ {fmt(cohen_kappa(pa, pb))}, X 일치 {fmt(eq(xa, xb))}(Gemini X=1 {sum(xa)}, 사용자 X=1 {sum(xb)}), "
                   f"근거 부족 일치 {fmt(eq(sa, sb))} κ {fmt(cohen_kappa(sa, sb))}, U 정확 일치 {fmt(eq(ua, ub))}")
    else:
        out.append("- P·U·X: 사용자 채점 없음")
    rows = []
    for s in key["sample"]:
        if not s["cc"]:
            continue
        g, u = j["cc"].get(cc_id[(s["hash"], s["rep"])]), j["user_cc"].get(s["user_id"])
        if g and u:
            rows.append((sum(c["ok"] for c in g["citations"]), len(g["citations"]), sum(c["ok"] for c in u["citations"]), len(u["citations"])))
    if rows:
        same = sum(1 for a, b, c, d in rows if (a, b) == (c, d))
        out.append(f"- CC (Gemini 대 사용자, 답변 {len(rows)}개): 맞은 인용/전체 합 Gemini {sum(r[0] for r in rows)}/{sum(r[1] for r in rows)}, 사용자 {sum(r[2] for r in rows)}/{sum(r[3] for r in rows)}, "
                   f"답변 단위로 (맞은 수, 전체 수)가 같은 답변 {same}/{len(rows)}")
    else:
        out.append("- CC: 사용자 채점 없음")
    return "\n".join(out)


def cmd_report(args) -> int:
    qs = load_questions()
    data, runs = load_data()
    rows = build_rows(data, runs, qs)
    anyhit, allhit = load_hit_sets(data)
    ids12 = sorted(qs)
    print(f"# RQ2 보고 (탐색 평가, 문항 {len(ids12)}개·모델 하나·채점자 하나, 유의성 주장 아님)\n")
    print(report_det(rows, anyhit, allhit))
    jf = JUDGE / "judged.json"
    if jf.exists():
        j = json.loads(jf.read_text(encoding="utf-8"))
        key = json.loads((JUDGE / "key.json").read_text(encoding="utf-8"))
        attach_judged(rows, j)
        n_main = sum(1 for e in j["exp"].values() if e["kind"] == "main")
        print(f"\n채점된 답변: P·U·X {len(j['main'])}/{n_main}, CC {len(j['cc'])}/{n_main}. 지시문 sha P·U·X {j['instructions_sha']}, CC {j['cc_sha']}")
        print(subset_table(rows, ids12, "## 2. 조건별 점수 — 전체 12문항(C 전체)", METRICS))
        print(subset_table(rows, anyhit, "## 3. 보조 부분집합: 인용 대상 Gold 일부 이상 hit(사전 등록, 선택 편향 있음, 기술 통계)", METRICS))
        print(subset_table(rows, allhit, "## 3b. 전부 hit 문항(5문항 미만이라 비교하지 않고 문항별 기술만)", METRICS))
        print("\n## 4. 쌍 비교(문항 단위, 전체 12문항; B→CO에서는 R08 제외)")
        print(paired_table(rows, ids12, [("A0", "A"), ("A", "B"), ("A", "C"), ("A", "CO"), ("C", "CO"), ("B", "CO")]))
        print("\n## 4b. 쌍 비교(일부 이상 hit 부분집합)")
        print(paired_table(rows, anyhit, [("A", "B"), ("A", "C"), ("A", "CO"), ("C", "CO")]))
        print("\n## 5. 문항별")
        print(per_question_table(rows, ids12, "P"))
        print(per_question_table(rows, ids12, "Pb"))
        print(per_question_table(rows, ids12, "X"))
        over = [(r["id"], r["cond"], fmt(qmean(r, "over"))) for r in rows if qmean(r, "over")]
        print(f"\n과잉 거절(인용 대상 Gold가 근거에 있는데 근거 부족을 밝힘, 문항·조건·3회 평균): {over or '없음'}")
        print(agreement_section(j, key))
        print(xcheck_section(j, key, data))
    return 0


# ───────────────────────── 오귀속 사용자 확인 ─────────────────────────
def cmd_xcheck(args) -> int:
    jf = JUDGE / "judged.json"
    if not jf.exists():
        print("judged.json이 없다. 먼저 Gemini 채점을 parse한다.")
        return 2
    qs = load_questions()
    data, runs = load_data()
    pmap = (data.get("meta") or {}).get("paperIdMap")
    j = json.loads(jf.read_text(encoding="utf-8"))
    first, by_hash = unique_answers(data, runs)
    flagged, clean = [], []
    for a, e in sorted(j["exp"].items()):
        if e["kind"] != "main" or a not in j["main"]:
            continue
        rec = {"hash": e["hash"], "rep": e["rep"], "qid": e["qid"], "gemini_X": j["main"][a]["misattribution"]}
        (flagged if rec["gemini_X"] else clean).append(rec)
    rng = random.Random(SEED + 1)
    cond_of = {it["payloadHash"]: it["cond"] for it in reversed(data["items"])}   # R08처럼 답변을 공유하는 B·CO는 앞선 조건으로 센다
    picked = list(flagged)
    for c in CONDS:
        pool = [r for r in clean if cond_of[r["hash"]] == c]
        picked += rng.sample(pool, min(N_X0_PER_COND, len(pool)))
    rng.shuffle(picked)
    rule5 = ("5. misattribution: 한 논문의 내용을 다른 논문의 것으로 서술한 문장이 있으면 1, 없으면 0입니다. 논문 키의 뜻은 [논문 범례]를 봅니다. "
             "다른 논문의 내용을 쓰더라도 어느 논문의 것인지 구분해 밝혔다면 0입니다.")
    lines = ["# RQ2 오귀속(X) 확인 묶음", "", "각 항목의 답변이 아래 기준(채점 지시문 규칙 5와 같다)에 따라 오귀속을 담고 있으면 1, 아니면 0으로 판단해 "
             "`.work/rq2/p0/judge/xcheck_user.json`에 `[{\"id\":\"K01\",\"misattribution\":0}, ...]` 꼴로 저장합니다. "
             "답변이 어느 조건에서 나왔는지는 알려 주지 않습니다. **각 항목의 `[질문이 가리키는 현재 논문]` 줄이 \"이 논문\"이 가리키는 논문입니다**(KI-35 확인 묶음에는 없던 줄).", "", "기준: " + rule5, ""]
    key = []
    for n, rec in enumerate(picked, 1):
        cid = f"K{n:02d}"
        it = first[rec["hash"]]
        lines += [render(cid, qs[rec["qid"]], it["payload"], [(f"{cid}", by_hash[rec["hash"]][rec["rep"]]["content"])], False), ""]
        key.append({"check_id": cid, **rec})
    (JUDGE / "xcheck.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (JUDGE / "xcheck_key.json").write_text(json.dumps({"seed": SEED + 1, "instructions_sha": j["instructions_sha"], "items": key}, ensure_ascii=False, indent=1), encoding="utf-8")
    (JUDGE / "xcheck_template.json").write_text(json.dumps([{"id": k["check_id"], "misattribution": None} for k in key], ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"확인 항목 {len(picked)}개(Gemini X=1 {len(flagged)}개 + X=0 표본 {len(picked) - len(flagged)}개). {JUDGE / 'xcheck.md'}")
    return 0


def xcheck_section(j, key, data) -> str:
    uf, kf = JUDGE / "xcheck_user.json", JUDGE / "xcheck_key.json"
    if not (uf.exists() and kf.exists()):
        return "\n## 오귀속 사용자 확인\n(아직 없음)"
    k = {i["check_id"]: i for i in json.loads(kf.read_text(encoding="utf-8"))["items"]}
    u = {o["id"]: o["misattribution"] for o in json.loads(uf.read_text(encoding="utf-8")) if o.get("misattribution") in (0, 1)}
    conds_of = defaultdict(list)
    for it in data["items"]:
        conds_of[it["payloadHash"]].append(it["cond"])
    fl = [c for c, i in k.items() if i["gemini_X"] and c in u]
    cl = [c for c, i in k.items() if not i["gemini_X"] and c in u]
    out = ["\n## 오귀속 사용자 확인 (Gemini 판정 대 사용자)",
           f"- Gemini X=1 답변 {len(fl)}개 중 사용자도 오귀속: {sum(u[c] for c in fl)}개. Gemini X=0 표본 {len(cl)}개 중 사용자가 오귀속으로 본 것: {sum(u[c] for c in cl)}개(채점자가 놓친 비율의 거친 점검)",
           "- 사용자가 오귀속으로 본 답변(문항, 조건; R08은 B와 CO가 같은 답변): " + "; ".join(
               f"{c}: {k[c]['qid']} {'/'.join(conds_of[k[c]['hash']])} (Gemini X={k[c]['gemini_X']})" for c in sorted(u) if u[c])]
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn in (("packets", cmd_packets), ("parse", cmd_parse), ("retry", cmd_retry), ("xcheck", cmd_xcheck), ("report", cmd_report)):
        p = sub.add_parser(name)
        p.add_argument("--groups-per-batch", type=int, default=GROUPS_PER_BATCH)
        p.set_defaults(fn=fn)
    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
