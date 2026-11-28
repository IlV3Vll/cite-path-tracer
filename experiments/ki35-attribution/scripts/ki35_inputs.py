"""KI-35 측정 입력: E3 답변 입력 중 근거가 둘 이상의 논문에서 온 것만 골라 paperId를 제품과 같은 arXiv ID로 바꾼다.

왜: E3 답변 입력의 paperId는 약어(`ZSR`, `SC` 등)이지만 제품의 paperId는 canonical arXiv ID(`2205.11916`)다(extension/src/lib/ids/arxivId.ts).
약어는 질문 속 논문 이름과 짝짓기 쉬워 오귀속을 과소평가했을 수 있다(타당성 위협). 이 스크립트는 같은 근거·같은 질문에서 라벨만 바꾼다.
선택 규칙(결과를 보기 전에 고정): 근거의 paperId 종류가 2개 이상인 입력. 단일 논문 입력(A 조건 전부 등)은 논문 혼동이 구조적으로 불가능해 제외한다.

사용(실험 폴더 experiments/ki35-attribution에서):
  python3 scripts/ki35_inputs.py         # ../e3-relation/.work/answer_inputs.json → .work/ki35/p0·v1/answer_inputs.json (같은 파일 두 벌)
이후 변형마다 작업 폴더를 따로 쓴다(ANSWER_WORK는 이 폴더 기준 상대 경로 또는 절대 경로):
  ANSWER_WORK=ki35-attribution/.work/ki35/p0 python3 ../common/scripts/answer_run.py --variant p0 --reps 3
  ANSWER_WORK=ki35-attribution/.work/ki35/v1 python3 ../common/scripts/answer_run.py --variant v1 --reps 3
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
E3 = HERE.parent / "e3-relation"  # 입력 원본(E3의 answer_inputs.json)은 e3-relation/.work에 있다
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(COMMON / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))

from app.schemas import ChatRequest  # noqa: E402

SRC = E3 / ".work" / "answer_inputs.json"
CORPUS = COMMON / "data" / "corpus.json"
OUT_DIRS = [HERE / ".work" / "ki35" / "p0", HERE / ".work" / "ki35" / "v1"]


def paper_id_map(corpus: dict) -> dict[str, str]:
    return {p["key"]: p["arxivId"] for p in corpus["papers"]}


def is_multi_paper(payload: dict) -> bool:
    return len({e["paperId"] for e in payload["evidence"]}) > 1


def relabel(payload: dict, pmap: dict[str, str]) -> dict:
    """evidence와 references의 paperId를 arXiv ID로 바꾼다. 그 밖의 필드는 그대로다."""
    out = json.loads(json.dumps(payload))
    for e in out["evidence"]:
        e["paperId"] = pmap[e["paperId"]]
    for r in out.get("references", []):
        r["paperId"] = pmap[r["paperId"]]
    return out


def build(src: dict, corpus: dict) -> dict:
    pmap = paper_id_map(corpus)
    items = []
    for it in src["items"]:
        if not is_multi_paper(it["payload"]):
            continue
        new = {**it, "payload": relabel(it["payload"], pmap)}
        ChatRequest.model_validate(new["payload"])  # 서버 스키마(extra=forbid, 참고문헌 일관성) 검증
        items.append(new)
    meta = {
        **(src.get("meta") or {}),
        "paperIdMap": pmap,
        "ki35": {"selection": "근거의 paperId 종류가 2개 이상인 입력", "source_items": len(src["items"]), "selected_items": len(items)},
    }
    return {"meta": meta, "items": items}


def main() -> int:
    src_bytes = SRC.read_bytes()
    out = build(json.loads(src_bytes), json.loads(CORPUS.read_text(encoding="utf-8")))
    out["meta"]["ki35"]["source_sha"] = hashlib.sha256(src_bytes).hexdigest()[:12]
    text = json.dumps(out, ensure_ascii=False)
    for d in OUT_DIRS:
        d.mkdir(parents=True, exist_ok=True)
        (d / "answer_inputs.json").write_text(text, encoding="utf-8")
    uniq = {hashlib.sha256(json.dumps({k: v for k, v in it["payload"].items() if k != "conversationId"}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12] for it in out["items"]}
    print(f"입력 {out['meta']['ki35']['source_items']}개 중 다중 논문 {len(out['items'])}개 선택, 고유 입력 {len(uniq)}개 (원본 sha {out['meta']['ki35']['source_sha']})")
    print("출력:", ", ".join(str(d / "answer_inputs.json") for d in OUT_DIRS))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
