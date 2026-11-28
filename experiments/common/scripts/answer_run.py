"""E3 답변 생성 실행기 (사용자가 실행한다. 이 작업 환경은 실제 제공자를 호출하지 못한다).

`answer_inputs.mjs`가 만든 `/v1/chat` 요청(.work/answer_inputs.json)을 서버와 같은 경로로 생성한다.
  요청 → ChatRequest(스키마 검증) → build_generation_input(서버 프롬프트) → 서버 어댑터와 같은 호출(스트리밍)

- 같은 근거가 들어간 입력(조건 A·B, Trail D0·D3에서 payload가 같은 것)은 한 번만 생성하고 반복(rep)만 늘린다.
  같은 입력을 받은 조건끼리는 답변도 같게 된다(차이를 표집 노이즈로 만들지 않는다). 대응은 `uses`에 남긴다.
- 결과는 `.work/answer_runs.jsonl`에 한 줄씩 덧붙이고, 끊겼다가 다시 실행하면 끝난 (입력, rep)을 건너뛴다.
- 응답 `model`, `finish_reason`, 토큰 사용량(추론 토큰 포함), 오류를 기록한다. 잘린 응답(finish_reason=length)도
  버리지 않고 기록한다(잘림 비율 자체가 결과다).
- 서버 설정은 환경변수(LLM_API_KEY, LLM_MODEL, LLM_BASE_URL, LLM_TOKEN_PARAM, LLM_TEMPERATURE 등)로, 제품과 같다.
  GENERATOR=openai가 필요하다. 키는 출력·파일에 남기지 않는다.

사용:
  cd experiments/e3-relation   # 기본 작업 폴더는 e3-relation/.work
  python3 ../common/scripts/answer_run.py --dry-run                 # 호출 없이 생성 수·프롬프트 크기만
  python3 ../common/scripts/answer_run.py --limit 3 --reps 1        # 소량
  python3 ../common/scripts/answer_run.py --reps 3                  # 전체(입력 수 × 3)
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent.parent  # 실험 폴더(scripts/의 상위). 데이터는 data/, 로컬 작업은 .work/
sys.path.insert(0, str(HERE / "scripts"))
sys.path.insert(0, str(HERE.parents[1] / "server"))

from app.generator import make_generator  # noqa: E402
from app.schemas import ChatRequest  # noqa: E402
from prompt_variants import VARIANTS, prompt_sha  # noqa: E402

# 작업 폴더. 환경변수 ANSWER_WORK(experiments/ 기준 상대 경로 또는 절대 경로)로 바꾼다. 기본값 `e3-relation/.work`는 E3 답변 단계 실행이다(RQ2·KI-35는 자기 폴더의 `.work/…`를 지정).
# KI-35 측정은 `.work/ki35/p0`, `.work/ki35/v1`처럼 변형마다 폴더를 따로 쓴다.
WORK = HERE.parent / os.environ.get("ANSWER_WORK", "e3-relation/.work")
INPUTS = WORK / "answer_inputs.json"
RUNS = WORK / "answer_runs.jsonl"
# 인용 표시는 제품 화면의 배지 파서(extension/src/lib/chat/citations.ts의 CITATION_GROUP)와 같은 규칙으로 읽는다.
# `[T1E1]`, `[근거 T1E1]`, `[근거 T1E1, T1E3]`을 모두 받고 그 밖의 대괄호(`[1]`, `[참고]`)는 무시한다.
_ID = r"T\d+E\d+"
_SEP = r"\s*[,，、]\s*(?:근거\s*)?"
CITE_GROUP = re.compile(rf"\[\s*(?:근거\s*)?({_ID}(?:{_SEP}{_ID})*)\s*\]")


def parse_citations(text: str) -> tuple[list[str], int]:
    """(인용 ID 목록(등장 순서, 중복 포함), 정확히 `[T1E1]` 꼴이 아닌 인용 묶음 수)."""
    ids: list[str] = []
    nonstandard = 0
    for m in CITE_GROUP.finditer(text):
        ids += re.findall(_ID, m.group(1))
        if not re.fullmatch(rf"\[{_ID}\]", m.group(0)):
            nonstandard += 1
    return ids, nonstandard


def payload_hash(payload: dict[str, Any]) -> str:
    """conversationId를 뺀 payload의 해시. 같은 질문·근거·참고문헌이면 같다."""
    body = {k: v for k, v in payload.items() if k != "conversationId"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]


def unique_inputs(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """payload가 같은 입력을 묶는다. 순서는 처음 나온 순서."""
    out: dict[str, dict[str, Any]] = {}
    for it in items:
        h = payload_hash(it["payload"])
        entry = out.setdefault(h, {"hash": h, "payload": it["payload"], "id": it["id"], "stratum": it["stratum"], "uses": []})
        entry["uses"].append({"key": it["key"], "trail": it["trail"], "cond": it["cond"]})
    return list(out.values())


def load_done(path: Path = RUNS) -> set[tuple[str, int]]:
    done: set[tuple[str, int]] = set()
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            if not r.get("error"):
                done.add((r["hash"], r["rep"]))
    return done


async def capture_stream(gen: Any, messages: list[dict[str, str]]) -> dict[str, Any]:
    """서버 어댑터의 `stream()`과 같은 요청(모델·메시지·요청 파라미터)을 보내고, `stream()`이 버리는
    finish_reason·model·usage를 함께 기록한다. 추가로 보내는 것은 `stream_options.include_usage`뿐이다."""
    started = time.monotonic()
    first: float | None = None
    parts: list[str] = []
    finish: str | None = None
    model: str | None = None
    usage: dict[str, Any] | None = None
    response = await gen._create(  # noqa: SLF001 (어댑터와 같은 호출 경로를 쓰기 위해)
        model=gen._model,  # noqa: SLF001
        messages=messages,
        stream=True,
        stream_options={"include_usage": True},
        **gen.request_params(gen._max_tokens, gen._temperature),  # noqa: SLF001
    )
    async for event in response:
        model = getattr(event, "model", None) or model
        if getattr(event, "usage", None):
            usage = event.usage.model_dump() if hasattr(event.usage, "model_dump") else dict(event.usage)
        if not event.choices:
            continue
        choice = event.choices[0]
        if choice.finish_reason:
            finish = choice.finish_reason
        piece = choice.delta.content
        if piece:
            if first is None:
                first = time.monotonic() - started
            parts.append(piece)
    text = "".join(parts)
    details = (usage or {}).get("completion_tokens_details") or {}
    return {
        "model": model,
        "finish_reason": finish,
        "content": text,
        "content_chars": len(text),
        "prompt_tokens": (usage or {}).get("prompt_tokens"),
        "completion_tokens": (usage or {}).get("completion_tokens"),
        "reasoning_tokens": details.get("reasoning_tokens") if isinstance(details, dict) else None,
        "ttft_s": round(first, 2) if first is not None else None,
        "elapsed_s": round(time.monotonic() - started, 2),
    }


def build_messages(payload: dict[str, Any], variant: str = "p0") -> tuple[list[dict[str, str]], list[str]]:
    """variant: `p0` 제품 프롬프트(server/app/prompt.py) 그대로, 그 밖의 변형은 prompt_variants.py."""
    req = ChatRequest.model_validate(payload)
    gi = VARIANTS[variant](req, [])
    return gi.messages, gi.evidence_ids


async def run_one(gen: Any, entry: dict[str, Any], rep: int, retries: int = 3, variant: str = "p0") -> dict[str, Any]:
    messages, evidence_ids = build_messages(entry["payload"], variant)
    base = {
        "hash": entry["hash"], "rep": rep, "id": entry["id"], "stratum": entry["stratum"], "uses": entry["uses"],
        "variant": variant, "prompt_sha": prompt_sha(variant),
        "evidence_ids": evidence_ids, "startedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "params": gen.request_params(gen._max_tokens, gen._temperature),  # noqa: SLF001
    }
    last = ""
    for attempt in range(retries):
        try:
            rec = await capture_stream(gen, messages)
            cited, nonstandard = parse_citations(rec["content"])
            return {**base, **rec, "cited_ids": cited, "cite_nonstandard": nonstandard, "error": None, "attempts": attempt + 1}
        except Exception as exc:  # noqa: BLE001 (제공자 오류는 종류가 다양하다. 기록하고 재시도한다)
            last = f"{type(exc).__name__}: {exc}"[:500]
            await asyncio.sleep(2 ** attempt)
    return {**base, "error": last, "attempts": retries}


async def main_async(args: argparse.Namespace) -> int:
    data = json.loads(INPUTS.read_text(encoding="utf-8"))
    entries = unique_inputs(data["items"])
    if args.limit:
        entries = entries[: args.limit]
    jobs = [(e, r) for e in entries for r in range(1, args.reps + 1)]
    done = load_done()
    todo = [(e, r) for e, r in jobs if (e["hash"], r) not in done]
    variant = args.variant
    sizes = [sum(len(m["content"]) for m in build_messages(e["payload"], variant)[0]) for e in entries]
    inputs_sha = hashlib.sha256(INPUTS.read_bytes()).hexdigest()[:12]
    print(f"작업 폴더 {WORK}, 프롬프트 변형 {variant}(prompt sha {prompt_sha(variant)})")
    print(f"입력 {len(data['items'])}개 → 고유 입력 {len(entries)}개 × {args.reps}회 = {len(jobs)}건, 남은 {len(todo)}건 (answer_inputs sha {inputs_sha})")
    print(f"프롬프트 글자: 중앙값 {sorted(sizes)[len(sizes)//2]}, 최대 {max(sizes)}, 합 {sum(sizes) * args.reps}")
    if args.dry_run:
        return 0
    gen = make_generator("openai")
    print(f"모델 {gen._model}, 호출 파라미터 {gen.request_params(gen._max_tokens, gen._temperature)}")  # noqa: SLF001
    sem = asyncio.Semaphore(args.concurrency)
    lock = asyncio.Lock()
    finished = 0

    async def worker(entry: dict[str, Any], rep: int) -> None:
        nonlocal finished
        async with sem:
            rec = await run_one(gen, entry, rep, variant=variant)
        async with lock:
            with RUNS.open("a", encoding="utf-8") as f:
                f.write(json.dumps({**rec, "inputs_sha": inputs_sha}, ensure_ascii=False) + "\n")
            finished += 1
            flag = rec.get("error") or rec.get("finish_reason")
            print(f"[{finished}/{len(todo)}] {entry['id']} rep{rep} {flag} {rec.get('completion_tokens')}tok")

    await asyncio.gather(*(worker(e, r) for e, r in todo))
    left = [1 for e, r in jobs if (e["hash"], r) not in load_done()]
    print(f"완료. 끝내지 못한 건 {len(left)}건(다시 실행하면 그 건만 다시 시도한다)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--limit", type=int, default=0, help="앞에서 N개의 고유 입력만")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--variant", choices=sorted(VARIANTS), default="p0", help="프롬프트 변형(기본 p0 = 제품 프롬프트)")
    ap.add_argument("--dry-run", action="store_true")
    return asyncio.run(main_async(ap.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
