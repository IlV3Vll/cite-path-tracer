"""RQ2 조건 C' 후보 2: 질문을 현재 논문 쪽과 인용 대상 쪽으로 나눈 뒤 인용 대상 쪽 하위 질의를 만든다(오프라인, LLM 호출 없음, 사전 등록).

결과(검색 순위)를 보기 전에 규칙을 고정하고 이 스크립트의 출력(rq2_c_subqueries.json)을 커밋한다.
규칙(기계적, Gold·요점·검색 결과를 쓰지 않는다):
  s1 = 질문의 마지막 절. 질문을 "고, "와 "? "에서 나눈 마지막 조각(마지막 조각이 물음표로 끝나게 유지). 새 단어를 더하지 않는다.
  s2 = s1 앞에 인용 대상 문헌의 제목을 붙인다. 제목은 현재 논문의 참고문헌 목록에서 인용 맥락 chunk가 인용한 refKey(rq2_c_context.json)의
       항목 제목이며 끝의 ", 20xx"는 뗀다. 제품이 IndexedDB에 저장하는 값이다(인용 대상 논문 본문에서 가져오지 않는다).
한계: 현재 논문 쪽 하위 질의는 RQ2 입력에서 현재 논문 chunk를 오라클로 직접 주므로 검색하지 않는다. R11처럼 마지막 절이 인용 대상 내용을 묻지
않는 문항은 그대로 둔다(규칙을 문항별로 바꾸지 않음). 제품 계획기의 실제 분해(LLM)는 별도 단계이며 이것은 규칙 기반 대리다.
사용: python3 scripts/rq2_c_subqueries.py   → .work/rq2_c_subqueries.json 과 rq2_c_subqueries.json(저장소용 사본)을 쓴다.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
W = HERE / ".work"


def last_clause(q: str) -> str:
    parts = [p for p in re.split(r"고,\s+|\?\s+", q.strip()) if p.strip()]
    last = parts[-1].strip()
    return last if last.endswith("?") else last + "?"


def build() -> dict[str, dict]:
    qs = json.loads((HERE / "data" / "rq2_questions.json").read_text(encoding="utf-8"))["questions"]
    ctx = json.loads((W / "rq2_c_context.json").read_text(encoding="utf-8"))
    out = {}
    for q in qs:
        refs = json.loads((COMMON / ".work" / "parsed" / f"{q['citing']}.json").read_text(encoding="utf-8"))["references"]
        key = ctx[q["id"]]["refKeys"][0]
        title = re.sub(r",\s*(19|20)\d\d\s*$", "", refs[key]["title"].strip())
        s1 = last_clause(q["question"])
        assert s1.rstrip("?") in q["question"], q["id"]
        out[q["id"]] = {"cited": q["cited"], "refKey": key, "title": title, "s1": s1, "s2": f"{title} {s1}"}
    return out


if __name__ == "__main__":
    res = build()
    text = json.dumps(res, ensure_ascii=False, indent=1)
    (W / "rq2_c_subqueries.json").write_text(text, encoding="utf-8")
    (HERE / "data" / "rq2_c_subqueries.json").write_text(text, encoding="utf-8")
    for k, v in res.items():
        print(k, "|", v["s1"], "|", v["title"])
