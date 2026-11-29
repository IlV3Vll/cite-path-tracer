"""answer_inputs.mjs의 출력(.work/answer_inputs.json)을 서버 스키마로 검증하고 프롬프트 크기를 센다(LLM 호출 없음).

서버의 ChatRequest(extra=forbid)로 모든 payload를 파싱해 전송 범위가 계약(D-13) 안인지 확인하고,
build_generation_input으로 서버가 만들 메시지의 글자 수를 낸다.

사용: cd experiments/e3-relation && python3 scripts/answer_inputs_check.py
"""
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))

from app.prompt import build_generation_input  # noqa: E402
from app.schemas import ChatRequest  # noqa: E402

data = json.loads((Path(__file__).resolve().parent.parent / ".work" / "answer_inputs.json").read_text(encoding="utf-8"))
sizes: dict[str, list[int]] = {}
truncated = 0
for it in data["items"]:
    req = ChatRequest.model_validate(it["payload"])  # 스키마 밖 필드·한도 초과면 예외
    gen = build_generation_input(req, [])
    chars = sum(len(m["content"]) for m in gen.messages)
    sizes.setdefault(it["stratum"], []).append(chars)
    truncated += sum(1 for e in it["payload"]["evidence"] if len(e["text"]) >= 8000)

print(f"스키마 검증 통과 {len(data['items'])}건, 근거 8000자 상한에 걸린 chunk {truncated}개")
for k in sorted(sizes):
    v = sizes[k]
    print(f"{k}: 프롬프트 글자 중앙값 {int(statistics.median(v))} 최대 {max(v)} (n={len(v)})")
