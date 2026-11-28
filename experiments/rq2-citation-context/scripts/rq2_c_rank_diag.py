"""RQ2 조건 C 검색 진단(탐색, LLM 호출 없음, 새 조건을 정하지 않음).

입력: .work/rq2_c_rank_orig.json, .work/rq2_c_rank_ctx.json (rq2_c_retrieval.mjs --k 500 --out ... 로 만든, 인용 대상 논문 전체 chunk 순위)
출력: 표준 출력(마크다운). 인용 대상 Gold chunk의 논문 안 순위, 상위 5개의 종류, 오프라인으로 조합해 본 변형의 hit 수.
주의: 변형은 12문항에서 사후에 본 것이다(Gold는 제가 작성했고 7문항의 Gold에 초록 chunk가 들어 있다). 최선을 고르는 용도가 아니다.
"""
from __future__ import annotations

import json
import re
import statistics
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
E3 = HERE.parent / "e3-relation"  # 공용 도구·데이터(.work, corpus.json, answer_*.py)는 e3-relation에 있다
W = E3 / ".work"


def load(name: str) -> dict[str, dict]:
    return {r["id"]: r for r in json.loads((W / name).read_text(encoding="utf-8"))["rows"]}


def rank(row: dict, g: str):
    return row["top"].index(g) + 1 if g in row["top"] else None


def kind(c: str) -> str:
    s = c.split(":")[1]
    return "초록" if s.startswith("abstract") else "표" if "_t" in s else "부록" if re.match(r"A\d", s) else "본문"


def rrf(a: list[str], b: list[str], k: int = 60) -> list[str]:
    sc: dict[str, float] = {}
    for lst in (a, b):
        for i, c in enumerate(lst):
            sc[c] = sc.get(c, 0) + 1 / (k + i + 1)
    return sorted(sc, key=lambda c: -sc[c])


def abstract_slots(top: list[str], m: int) -> list[str]:
    ab = sorted(c for c in top if ":abstract" in c)[:m]
    return (ab + [c for c in top if c not in ab])[:5]


def main() -> None:
    O, C = load("rq2_c_rank_orig.json"), load("rq2_c_rank_ctx.json")
    S1 = load("rq2_c_rank_sub1.json") if (W / "rq2_c_rank_sub1.json").exists() else None  # C' 후보 2(사전 등록 rq2_c_subqueries.json)
    S2 = load("rq2_c_rank_sub2.json") if (W / "rq2_c_rank_sub2.json").exists() else None
    ids = sorted(O)
    out = ["# RQ2 조건 C 검색 진단 (인용 대상 논문 전체 순위, 제품 searchTrail, k=500)\n"]
    extra = ("| 순위 하위질의 s1 | 순위 제목+s1 (s2) " if S1 and S2 else "")
    out.append("| 문항 | 인용 대상(chunk 수) | Gold chunk | 순위 질문 원문 | 순위 인용 맥락 " + extra + "|\n|---|---|---|---|---" + ("|---|---" if extra else "") + "|")
    ro, rc = [], []
    for i in ids:
        for g in O[i]["gold"]:
            a, b = rank(O[i], g), rank(C[i], g)
            ro.append(a)
            rc.append(b)
            tail = f" {rank(S1[i], g)} | {rank(S2[i], g)} |" if S1 and S2 else ""
            out.append(f"| {i} | {O[i]['cited']}({len(O[i]['top'])}) | {g.split(':')[1]} | {a} | {b} |" + tail)
    n = len(ro)
    better = sum(b < a for a, b in zip(ro, rc))
    worse = sum(b > a for a, b in zip(ro, rc))
    out.append(f"\nGold chunk {n}개 기준: 순위가 맥락에서 더 좋아진 것 {better}, 나빠진 것 {worse}, 같음 {n - better - worse}. "
               f"순위 중앙값 원문 {statistics.median(ro)}, 맥락 {statistics.median(rc)} (인용 대상 논문당 chunk 70~161개).")
    out.append(f"문항 단위로 최고 Gold 순위가 맥락에서 5위 안인 문항 {sum(min(rank(C[i], g) for g in C[i]['gold']) <= 5 for i in ids)}, "
               f"원문에서 5위 안인 문항 {sum(min(rank(O[i], g) for g in O[i]['gold']) <= 5 for i in ids)}.")
    kc = Counter(kind(c) for i in ids for c in C[i]["top"][:5])
    ko = Counter(kind(c) for i in ids for c in O[i]["top"][:5])
    if S1 and S2:
        for nm, X in (("s1", S1), ("s2", S2)):
            r2 = [rank(X[i], g) for i in ids for g in X[i]["gold"]]
            b = sum(y < a for a, y in zip(rc, r2)); w = sum(y > a for a, y in zip(rc, r2))
            out.append(f"\n{nm} 대 인용 맥락(Gold {len(r2)}개): 순위가 더 좋아진 것 {b}, 나빠진 것 {w}, 같음 {len(r2) - b - w}. 순위 중앙값 {statistics.median(r2)}, 최고 Gold 순위 5위 안인 문항 "
                       f"{sum(min(rank(X[i], g) for g in X[i]['gold']) <= 5 for i in ids)}/12. 상위 5개 종류 {dict(Counter(kind(c) for i in ids for c in X[i]['top'][:5]))}.")
    out.append(f"\n상위 5개(12문항×5=60개)의 종류: 맥락 {dict(kc)}, 원문 {dict(ko)}.")
    out.append("\n## 오프라인 조합(인용 대상 한 편, k=5, 사후 관찰)\n\n| 변형 | Gold 전부 | 일부 이상 |\n|---|---|---|")
    variants = {
        "원문": lambda i: O[i]["top"][:5], "인용 맥락(사전 등록 C)": lambda i: C[i]["top"][:5],
        "RRF(원문, 맥락)": lambda i: rrf(O[i]["top"], C[i]["top"])[:5],
        **({"C' 후보2 s1(마지막 절)": lambda i: S1[i]["top"][:5], "C' 후보2 s2(제목+마지막 절)": lambda i: S2[i]["top"][:5]} if S1 and S2 else {}),
        "맥락 + 초록 chunk 1개 앞에 둠": lambda i: abstract_slots(C[i]["top"], 1),
        "맥락 + 초록 chunk 2개 앞에 둠": lambda i: abstract_slots(C[i]["top"], 2),
    }
    for name, fn in variants.items():
        al = an = 0
        for i in ids:
            f = sum(g in fn(i) for g in O[i]["gold"])
            al += f == len(O[i]["gold"])
            an += f > 0
        out.append(f"| {name} | {al}/12 | {an}/12 |")
    out.append("\n### Gold를 초록 chunk와 그 밖의 chunk로 나눠 본 hit (순환성 점검)\n\n| 변형 | 초록이 아닌 Gold(13개) 중 상위 5 | 초록 Gold(7개) 중 상위 5 |\n|---|---|---|")
    for name, fn in variants.items():
        na = ab = 0
        for i in ids:
            t = fn(i)
            for g in O[i]["gold"]:
                if g in t:
                    ab += ":abstract" in g
                    na += ":abstract" not in g
        tot_na = sum(":abstract" not in g for i in ids for g in O[i]["gold"])
        tot_ab = sum(":abstract" in g for i in ids for g in O[i]["gold"])
        out.append(f"| {name} | {na}/{tot_na} | {ab}/{tot_ab} |")
    out.append("""
## 해석과 메모 (사후 관찰, 12문항, 사전 등록 규칙의 s1·s2를 그대로 보고)

- 인용 대상 쪽 마지막 절만 쓴 s1은 맥락(사전 등록 C)보다 낫지 않았다(Gold 순위가 좋아진 것 8, 나빠진 것 11). 마지막 절이 "그 방법은", "그 연구는"처럼 대명사로 시작하는 문항이 6개라 인용 대상을 가리키는 단어가 없어서로 보이나 이 원인은 확인하지 못했다.
- 제목을 붙인 s2는 전부 hit가 7/12, 일부 이상 8/12다. 그러나 s2의 상위 5개에는 초록 chunk가 8개 들어 있고(맥락은 1개) 초록 Gold 7개 중 4개가 잡혔다. 초록이 아닌 Gold는 8/13(맥락 6/13)이라 초록 쪽을 뺀 이득은 작다. 즉 s2의 hit 상승 가운데 상당 부분은 제목 단어가 초록 chunk를 끌어올린 것이고 초록 chunk를 Gold에 넣은 것은 제가 한 선택이라 순환적이다. 이 hit가 답변 품질로 이어지는지는 생성을 해 봐야 알고, 조건 B에서 초록이 Pb를 올린 결과(.75)와 겹치는 정보일 수 있다.
- 제목은 현재 논문의 참고문헌 목록에서 가져온 값이라 제품이 이미 저장한 데이터이고 새 전송 필드는 없다. 다만 질의에 제목을 붙이는 단계와 인용 대상 논문을 가리키는 단계는 현재 제품에 없다.
- 상위 5개 안의 부록 chunk 비중은 맥락 12/60, 원문 11/60, s1 10/60, s2 1/60이다. 추후 검색 개선 검토 항목으로 메모만 남긴다(임베딩 입력·chunk 필터 변경은 별도 승인 건).
- 규칙 기반 분해는 계획기의 실제 분해(LLM)가 아니다. 실제 계획기의 질의는 별도 단계(`rq2_planner_inputs.jsonl`, 사용자 실행)로 측정한다.
- 본격 비교와 제품 채택 판단에는 새 문항 세트가 필요하다(Gold를 작성한 문항으로 변형을 고른 것이므로 과적합·초록 편향을 배제하지 못한다).
""")
    print("\n".join(out))


if __name__ == "__main__":
    main()
