"""RQ2 생성 입력 준비: .work/rq2_inputs.json(rq2_inputs.mjs 출력)을 생성 실행기(answer_run.py)가 읽는 형태로 쓴다.

출력: .work/rq2/<variant>/answer_inputs.json  (items: key, id, trail="RQ2", stratum="RQ2", cond, payload, evidenceKeys, evidenceChars)
실행(사용자): ANSWER_WORK=rq2-citation-context/.work/rq2/p0 python3 ../common/scripts/answer_run.py --variant p0 --reps 3
  - 같은 payload(conversationId 제외)는 생성 실행기가 한 번만 생성하고 여러 조건이 같이 쓴다(예: B와 CO가 같은 근거를 받는 문항).
    이런 조건 쌍은 같은 답변을 공유하므로 이 파일의 `shared`에 기록하고, 해석에서 독립 표본으로 세지 않는다.
"""
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
COMMON = HERE.parent / "common"  # 공용 도구·데이터(answer_*.py, 코퍼스, 질문, 파싱 결과)는 common에 있다
SRC = HERE / ".work" / "rq2_inputs.json"


def payload_hash(payload: dict) -> str:
    body = {k: v for k, v in payload.items() if k != "conversationId"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]


def build(src: dict, variant: str = "p0") -> dict:
    items = []
    for it in src["items"]:
        items.append({**it, "trail": "RQ2", "stratum": "RQ2", "payloadHash": payload_hash(it["payload"])})
    by_hash: dict[str, list[str]] = {}
    for it in items:
        by_hash.setdefault(it["payloadHash"], []).append(it["key"])
    shared = [keys for keys in by_hash.values() if len(keys) > 1]
    meta = {**src["meta"], "variant": variant, "uniqueInputs": len(by_hash), "shared": shared,
            "note": "RQ2 생성 입력. LLM 호출 없음. shared의 키들은 같은 payload라 답변을 공유한다"}
    return {"meta": meta, "items": items}


def main() -> int:
    variant = sys.argv[1] if len(sys.argv) > 1 else "p0"
    out_dir = HERE / ".work" / "rq2" / variant
    out_dir.mkdir(parents=True, exist_ok=True)
    out = build(json.loads(SRC.read_text(encoding="utf-8")), variant)
    (out_dir / "answer_inputs.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(f"RQ2 입력 {len(out['items'])}개, 고유 입력 {out['meta']['uniqueInputs']}개, 답변을 공유하는 조건 묶음 {len(out['meta']['shared'])}개 {out['meta']['shared']}")
    print(f"→ {out_dir / 'answer_inputs.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
