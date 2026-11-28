"""gpt-6-luna(또는 LLM_MODEL로 지정한 모델) 답변 스트리밍 스모크 테스트. 사용자가 실행한다.

확인하는 것(05 KI-19·§6 "스트리밍·finish_reason 실호출 확인"):
  1. 스트리밍이 끝까지 오는가(finish_reason이 stop인가, length로 잘리지 않는가)
  2. 추론 토큰이 출력 토큰 상한(제품 기본 max_tokens 4096)을 얼마나 쓰는가 → 답변이 비는지/잘리는지
  3. 응답의 model 필드가 기대한 모델인가
  4. 답변에 [근거ID]가 들어 있고 이번 요청의 근거 ID 안에 있는가
요청은 서버 어댑터와 같은 경로(ChatRequest → build_generation_input → 같은 요청 파라미터)로 보내고,
`stream()`이 버리는 finish_reason·usage만 추가로 받는다(stream_options.include_usage).

사용 (키는 환경변수로만, 출력·파일에 남기지 않는다):
  export GENERATOR=openai LLM_API_KEY=...        # 키
  export LLM_MODEL=gpt-6-luna LLM_BASE_URL=https://api.openai.com/v1
  export LLM_TOKEN_PARAM=max_completion_tokens LLM_TEMPERATURE=1
  cd experiments/e3-relation                # 실험 폴더에서 실행한다. 입력은 ANSWER_WORK(기본 e3-relation/.work)의 answer_inputs.json
  node scripts/answer_inputs.mjs            # .work/answer_inputs.json 이 있어야 한다
  python3 ../common/scripts/answer_smoke.py                 # 서로 다른 3개 입력 1회씩(약 3회 호출)
  python3 ../common/scripts/answer_smoke.py --n 5 --long    # 프롬프트가 가장 긴 입력을 포함해 5개

결과는 화면에 요약하고 ANSWER_WORK 작업 폴더의 smoke_out.json에 답변 본문까지 저장한다. 실제 제공자 호출 비용이 든다.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent  # common/(scripts/의 상위)
sys.path.insert(0, str(HERE / "scripts"))

from answer_run import INPUTS, WORK, parse_citations, build_messages, capture_stream, unique_inputs  # noqa: E402
from app.generator import make_generator  # noqa: E402


def pick(entries: list[dict], n: int, include_long: bool) -> list[dict]:
    """층이 다른 입력을 고르고, include_long이면 프롬프트가 가장 긴 입력을 하나 포함한다."""
    chosen: list[dict] = []
    seen: set[str] = set()
    if include_long:
        longest = max(entries, key=lambda e: sum(len(m["content"]) for m in build_messages(e["payload"])[0]))
        chosen.append(longest)
        seen.add(longest["stratum"])
    for e in entries:
        if len(chosen) >= n:
            break
        if e["stratum"] not in seen:
            chosen.append(e)
            seen.add(e["stratum"])
    for e in entries:  # 층이 모자라면 앞에서부터 채운다
        if len(chosen) >= n:
            break
        if e not in chosen:
            chosen.append(e)
    return chosen[:n]


async def main_async(args: argparse.Namespace) -> int:
    if not INPUTS.exists():
        print("`.work/answer_inputs.json`이 없다. 먼저 `node scripts/answer_inputs.mjs`를 실행한다.", file=sys.stderr)
        return 2
    entries = unique_inputs(json.loads(INPUTS.read_text(encoding="utf-8"))["items"])
    gen = make_generator("openai")  # GENERATOR=openai와 LLM_API_KEY가 없으면 여기서 오류가 난다
    print(f"모델 {gen._model}  요청 파라미터 {gen.request_params(gen._max_tokens, gen._temperature)}")  # noqa: SLF001
    results = []
    problems = 0
    for e in pick(entries, args.n, args.long):
        messages, ids = build_messages(e["payload"])
        chars = sum(len(m["content"]) for m in messages)
        try:
            rec = await capture_stream(gen, messages)
        except Exception as exc:  # noqa: BLE001
            print(f"- {e['id']} ({e['stratum']}) 호출 실패: {type(exc).__name__}: {str(exc)[:300]}")
            problems += 1
            results.append({"id": e["id"], "error": f"{type(exc).__name__}: {exc}"[:500]})
            continue
        cited, nonstandard = parse_citations(rec["content"])
        bad = [c for c in cited if c not in ids]
        flags = []
        if rec["finish_reason"] != "stop":
            flags.append(f"finish_reason={rec['finish_reason']}")
        if rec["content_chars"] == 0:
            flags.append("답변 비어 있음")
        if not cited:
            flags.append("[근거ID] 없음")
        if bad:
            flags.append(f"없는 근거ID {bad}")
        problems += bool(flags)
        print(
            f"- {e['id']} ({e['stratum']}) 프롬프트 {chars}자 | model={rec['model']} finish={rec['finish_reason']} "
            f"답변 {rec['content_chars']}자 | 토큰 입력 {rec['prompt_tokens']} 출력 {rec['completion_tokens']} "
            f"(추론 {rec['reasoning_tokens']}) | 첫 토큰 {rec['ttft_s']}초 전체 {rec['elapsed_s']}초 | "
            f"{'문제: ' + ', '.join(flags) if flags else '이상 없음'}"
        )
        results.append({"id": e["id"], "stratum": e["stratum"], "prompt_chars": chars, "evidence_ids": ids, **rec, "cited_ids": cited, "cite_nonstandard": nonstandard, "flags": flags})
    (WORK / "smoke_out.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n{len(results)}건 중 문제 {problems}건. 본문은 {WORK / 'smoke_out.json'}")
    if problems:
        print("문제가 있으면 이 출력을 그대로 알려 준다(특히 finish_reason=length는 max_tokens 4096을 추론이 소진했다는 뜻이다).")
    return 1 if problems else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=3)
    ap.add_argument("--long", action="store_true", help="프롬프트가 가장 긴 입력을 포함")
    return asyncio.run(main_async(ap.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
