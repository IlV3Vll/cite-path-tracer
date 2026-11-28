"""CC 사용자 판정 시트: Gemini가 CC=0으로 준 인용을 사용자가 근거 chunk 본문과 대조해 판정하도록 묶는다.

맹검 한계: 0으로 준 인용만 모으므로 Gemini의 판정이 드러난다(이유 문장은 저장돼 있지 않아 보이지 않는다).
사용법(ANSWER_WORK=rq2-citation-context/.work/rq2/p0):
  python3 scripts/rq2_cc_adjudication.py make      → judge/cc_adjudication.md, cc_adjudication_template.json, cc_adjudication_key.json
  python3 scripts/rq2_cc_adjudication.py compare   → 사용자 판정(judge/cc_adjudication_user.json)과 Gemini 대조 요약
같은 ID가 한 답변에서 여러 번 인용되면 Gemini의 0이 어느 위치인지 알 수 없어, 그 ID의 모든 위치를 따로 판정하게 한다.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "common" / "scripts"))
import rq2_judge as R  # noqa: E402
from answer_judge import evidence_text  # noqa: E402

JUDGE = R.JUDGE


def preceding_sentence(text: str, start: int) -> str:
    head = R.CITE_GROUP.sub("", text[:start])
    # 표시 앞 한 문장: 직전 문장 끝(마침표·물음표·줄바꿈) 이후부터
    parts = re.split(r"(?<=[.!?。])\s+|\n+", head)
    parts = [p for p in parts if p.strip()]
    return re.sub(r"\s+", " ", parts[-1]).strip() if parts else ""


def occurrences(text: str, ref: str) -> list[dict]:
    out = []
    for m in R.CITE_GROUP.finditer(text):
        ids = R.parse_citations(m.group(0))[0]
        if ref in ids:
            out.append({"marker": m.group(0), "sentence": preceding_sentence(text, m.start())})
    return out


def evidence_block(payload: dict, ref: str) -> str:
    e = next(x for x in payload["evidence"] if x["evidenceId"] == ref)
    ids = set(e.get("referenceIds") or [])
    refs = [r for r in (payload.get("references") or []) if r["paperId"] == e["paperId"] and r["refKey"] in ids]
    sub = {**payload, "evidence": [e], "references": refs}
    return evidence_text(sub)


def build():
    j = json.loads((JUDGE / "judged.json").read_text(encoding="utf-8"))
    data, runs = R.load_data()
    by_run = {(r["hash"], r["rep"]): r for r in runs}
    by_hash = {it["payloadHash"]: it for it in data["items"]}
    qs = R.load_questions()
    zeros = [(a, c["ref"]) for a, v in j["cc"].items() for c in v["citations"] if c["ok"] == 0]
    # 같은 (답변, ID)가 여러 번 0이면 위치를 구분 못 하므로 한 항목으로 묶는다
    seen, ordered = set(), []
    for a, ref in zeros:
        if (a, ref) not in seen:
            seen.add((a, ref))
            ordered.append((a, ref, zeros.count((a, ref))))
    md = ["# CC 사용자 판정 시트 (Gemini가 0으로 준 인용)\n",
          "각 항목의 [답변 속 표시 위치]마다, **그 표시가 붙은 문장이 표시된 근거(본문 또는 서지정보 줄)에 뒷받침되는지** 1/0으로 판정합니다.",
          "기준은 `RQ2_CC_JUDGE.md`의 지시문과 같습니다(표시 바로 앞 한 문장, 재진술·요약은 뒷받침, 수치·주체가 다르면 0, "
          "문장에 근거가 여러 개면 자기 몫을 정확히 뒷받침하면 1, 단일 표시가 일부만 뒷받침하면 0).",
          "한계: 0으로 준 인용만 모았기 때문에 Gemini의 판정을 이미 알고 판정하게 됩니다(이유 문장은 저장돼 있지 않아 보이지 않습니다).\n",
          "결과는 `cc_adjudication_template.json`의 `ok`(1/0)에 적습니다. 위치가 여러 개면 순서대로 적습니다.\n"]
    template, key = {}, {}
    for n, (a, ref, cnt) in enumerate(ordered, 1):
        e = j["exp"][a]
        it = by_hash[e["hash"]]
        run = by_run[(e["hash"], e["rep"])]
        q = qs[e["qid"]]
        occ = occurrences(run["content"], ref)
        aid = f"J{n:02d}"
        md += [f"---\n## {aid}  (문항 {e['qid']}, 조건 {it['cond']}, 반복 {e['rep']}, 인용 {ref})\n",
               R.current_line(q), f"[질문] {it['payload']['question']}\n",
               f"### 표시된 근거 [{ref}]\n```\n{evidence_block(it['payload'], ref)}\n```\n",
               "### 답변 전문\n```\n" + run["content"].strip() + "\n```\n",
               f"### 판정할 위치 ({len(occ)}곳)\n"]
        for i, o in enumerate(occ, 1):
            md.append(f"{i}. 표시 `{o['marker']}` ← 문장: {o['sentence']}")
        md.append("")
        template[aid] = {"ref": ref, "ok": [None] * len(occ)}
        key[aid] = {"answer": a, "hash": e["hash"], "rep": e["rep"], "qid": e["qid"], "cond": it["cond"], "ref": ref,
                    "gemini_zero_count": cnt, "n_occ": len(occ)}
    (JUDGE / "cc_adjudication.md").write_text("\n".join(md), encoding="utf-8")
    (JUDGE / "cc_adjudication_template.json").write_text(json.dumps(template, ensure_ascii=False, indent=1), encoding="utf-8")
    (JUDGE / "cc_adjudication_key.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")
    n_pos = sum(k["n_occ"] for k in key.values())
    print(f"Gemini CC=0 인용 {len(zeros)}개 → 판정 항목 {len(ordered)}개(답변·ID 단위), 판정 위치 {n_pos}곳")
    return 0


def compare():
    key = json.loads((JUDGE / "cc_adjudication_key.json").read_text(encoding="utf-8"))
    user = json.loads((JUDGE / "cc_adjudication_user.json").read_text(encoding="utf-8"))
    tot = ok1 = 0
    by_cond: dict[str, list[int]] = {}
    lines = []
    for aid, k in key.items():
        u = user[aid]["ok"]
        if len(u) != k["n_occ"] or any(x not in (0, 1) for x in u):
            raise SystemExit(f"{aid}: ok 길이·값 오류 {u}")
        tot += len(u)
        ok1 += sum(u)
        by_cond.setdefault(k["cond"], []).extend(u)
        lines.append(f"- {aid} {k['qid']} {k['cond']} {k['ref']}: 사용자 {u} (Gemini 0 {k['gemini_zero_count']}개)")
    print(f"사용자 판정 위치 {tot}곳 중 1(맞음) {ok1}곳, 0 {tot - ok1}곳")
    for c, v in sorted(by_cond.items()):
        print(f"  조건 {c}: {sum(v)}/{len(v)}가 1")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(build() if sys.argv[1:] == ["make"] else compare() if sys.argv[1:] == ["compare"] else print(__doc__) or 2)
