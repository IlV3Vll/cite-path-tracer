"""질의 계획기(server/app/planner.py) 평가. 사용자 환경에서 실제 LLM으로 실행한다(결과를 돌려받는다).

두 모드
- direct(기본): 서버 코드의 계획기를 HTTP 없이 직접 호출한다. mock_history를 대화 이력으로 넣을 수 있어
  후속 질문 평가가 가능하다. 서버와 같은 프롬프트·같은 모델·같은 파싱을 쓴다(server/.env의 LLM_API_KEY 등).
- http: 실행 중인 서버의 `POST /v1/plan`을 호출해 종단 지연과 실패(error 이벤트)율을 잰다.
  서버 이력에 mock_history를 넣을 방법이 없어 needs_history 질문은 제외한다. no_retrieval이면 서버가 직접 답변도 생성한다(LLM 호출 추가).

사용
  # 1) 질의 140개: 행동(retrieve/no_retrieval)·scope·질의 수 정확도, 지연
  python scripts/eval_planner.py queries --queries data/queries_ai_draft.jsonl --out planner_queries_results.json
  # 2) Qasper 단일 질문 + 합성 복합 질문의 계획 생성 (이어서 run_planned.mjs가 검색 성능을 잰다)
  node scripts/export_eval_inputs.mjs qasper_validation_50.jsonl --out eval_inputs.jsonl
  python scripts/eval_planner.py plans --inputs eval_inputs.jsonl --out plans_eval.jsonl
  # 3) 서버 HTTP 지연·실패율
  python scripts/eval_planner.py http --base-url http://127.0.0.1:8000 --queries data/queries_ai_draft.jsonl --out planner_http_results.json

연결 확인: python scripts/eval_planner.py ping [--times 2] [--llm-model M --llm-base-url U]  (키는 환경변수 LLM_API_KEY. 사용량·캐시·한도 헤더 출력)
공통 옵션: --llm-model M --llm-base-url U(환경변수 LLM_MODEL·LLM_BASE_URL 대신, http 제외) --concurrency N(기본 1) --limit N(앞에서 N개만, 비용 확인용) --planner stub|llm|decisions
속도 조절(기본 켜짐): --rpm 25 --tpm 7000 --est-output-tokens 220 --chars-per-token 1.6. 1분 창에서 요청 수와 추정 토큰 수가 한도를 넘지 않게 호출 전에 기다린다
  (Groq 무료 gpt-oss-120b 기준 30 RPM / 8K TPM / 1K RPD / 200K TPD의 여유 있는 값). 끄려면 --no-throttle.
  토큰은 프롬프트 글자 수/1.6 + --est-output-tokens로 추정한다(사용자 실측 한 점에서 역산). 일일 한도(TPD·RPD)는 조절하지 못한다:
  연속 5번 RateLimitError면 남은 항목을 건너뛰고 저장한다(--max-consecutive-errors).
이어서 돌리기: --retry-from <이전 결과>. 계획이 있는 항목은 유지하고 없는 항목만 다시 돌려 합친다(queries·plans·http 공통).
`--planner stub`은 LLM 없이 질문 그대로 한 번 검색하는 계획을 돌려준다(파이프라인 배선 확인용. 정확도 수치는 의미가 없다).
`--planner decisions`(PROPOSED, 05 D-28 후보): 분류(action·scope·이전 대화 의존·복합)는 OpenAI Decisions API, 질의 생성이 필요한 질문만 생성형.
  환경변수 LLM_API_KEY(OpenAI 키)·DECISIONS_MODEL(기본 gpt-6-luna)이 필요하고 `--no-throttle`을 권한다(기본 속도 조절은 Groq 한도 기준).
  문턱 값은 --th-no --th-global --th-depends --th-compound. 결과 행의 trace에 경로(decisions|generative)와 분류 확률이 남고 요약에 paths가 붙는다.
  문턱 값은 dev 분할에서만 정하고 test 분할에서 확인한다. 단일 자기완결 질문은 질문 원문이 질의가 되므로 Qasper 단일 질문의 recall이 fixed-5와 같아진다(배선 확인에 쓸 수 있다).

주의: 질의 140개는 AI 초안(reviewed:false)이고 정답 라벨은 정책 결정(2026-11-18)을 반영한 것이다. 사람 검수 전 수치는 참고용이다.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import statistics
import threading
import sys
import time
import urllib.error
import urllib.request
import uuid
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[3] / "server"
sys.path.insert(0, str(SERVER_DIR))

from app.generator import DEFAULT_LLM_BASE_URL, DEFAULT_LLM_MODEL, make_generator  # noqa: E402
from app.main import load_env_file  # noqa: E402
from app.planner import K_BY_QUERY_COUNT, Plan, StubPlanner, make_planner  # noqa: E402
from app.prompt import PLANNER_SYSTEM_PROMPT, build_planner_messages  # noqa: E402
from app.store import Turn  # noqa: E402


def read_jsonl(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def pct(values: list[float], p: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, round(p / 100 * (len(ordered) - 1))))
    return round(ordered[idx], 3)


def latency_summary(values: list[float]) -> dict:
    return {
        "n": len(values),
        "mean": round(statistics.fmean(values), 3) if values else None,
        "p50": pct(values, 50),
        "p95": pct(values, 95),
        "max": round(max(values), 3) if values else None,
    }


def to_turns(mock_history: list[dict] | None) -> list[Turn]:
    """[{role:user},{role:assistant}, ...] → Turn 목록. 짝이 안 맞는 꼬리는 버린다."""
    turns: list[Turn] = []
    pending: str | None = None
    for m in mock_history or []:
        if m["role"] == "user":
            pending = m["content"]
        elif m["role"] == "assistant" and pending is not None:
            turns.append(Turn(pending, m["content"]))
            pending = None
    return turns


# ---------------------------------------------------------------------------
# 속도 조절
# ---------------------------------------------------------------------------

CHARS_PER_TOKEN = 1.6  # 사용자 실측(이전 프롬프트 약 1,010자 → 입력 621토큰)에서 역산한 값. 프롬프트가 바뀌면 달라진다.
DIRECT_ANSWER_TOKENS = 800  # http 모드에서 no_retrieval이면 서버가 직접 답변을 한 번 더 생성한다(추정)


class RateLimiter:
    """1분 슬라이딩 창에서 요청 수(rpm)와 토큰 수(tpm)를 넘지 않게 호출 전에 기다린다. 스레드 안전.

    토큰은 호출자가 넘기는 추정값이다. 한 번의 호출이 tpm보다 커도 창이 비면 통과시킨다(영원히 기다리지 않는다).
    """

    WINDOW = 60.0

    def __init__(self, rpm: int, tpm: int, clock=time.monotonic, sleep=time.sleep):
        self.rpm, self.tpm = rpm, tpm
        self._clock, self._sleep = clock, sleep
        self._events: list[tuple[float, int]] = []
        self._lock = threading.Lock()
        self.waited_s = 0.0

    def _purge(self, now: float) -> None:
        self._events = [(t, n) for t, n in self._events if now - t < self.WINDOW]

    def acquire(self, tokens: int) -> None:
        while True:
            with self._lock:
                now = self._clock()
                self._purge(now)
                used = sum(n for _, n in self._events)
                if not self._events or (len(self._events) < self.rpm and used + tokens <= self.tpm):
                    self._events.append((now, tokens))
                    return
                wait = self.WINDOW - (now - self._events[0][0]) + 0.05
            self._sleep(wait)
            self.waited_s += wait

    def charge(self, tokens: int) -> None:
        """기다리지 않고 이미 일어난 호출(예: 서버의 직접 답변)을 창에 기록한다."""
        with self._lock:
            self._events.append((self._clock(), tokens))


def estimate_planner_tokens(question: str, history: list[Turn], est_output: int, chars_per_token: float = CHARS_PER_TOKEN) -> int:
    chars = sum(len(m["content"]) for m in build_planner_messages(question, history))
    return int(chars / chars_per_token) + est_output


class ThrottledPlanner:
    def __init__(self, inner, limiter: RateLimiter, est_output: int, chars_per_token: float = CHARS_PER_TOKEN):
        self._inner, self._limiter, self._est_output = inner, limiter, est_output
        self._cpt = chars_per_token
        self.name = getattr(inner, "name", "throttled")

    async def plan(self, question: str, history: list[Turn]) -> Plan:
        await asyncio.to_thread(self._limiter.acquire, estimate_planner_tokens(question, history, self._est_output, self._cpt))
        return await self._inner.plan(question, history)


def make_limiter(args) -> RateLimiter | None:
    if args.no_throttle or args.planner == "stub":
        return None
    return RateLimiter(args.rpm, args.tpm)


def decision_thresholds(args) -> dict:
    """--th-* 옵션 중 지정된 것만 DecisionPlanner 생성자 인자로 돌려준다(없으면 코드의 임시 기본값)."""
    names = {"th_no": "no_retrieval_min", "th_global": "global_min", "th_depends": "generate_if_depends", "th_compound": "generate_if_compound"}
    return {kw: getattr(args, attr) for attr, kw in names.items() if getattr(args, attr, None) is not None}


def run_meta(planner_kind: str, thresholds: dict | None = None) -> dict:
    """결과가 어느 모델로 만들어졌는지 남긴다. 모델이 다르면 수치를 서로 비교하거나 제품 성능으로 읽지 않는다."""
    if planner_kind == "stub":
        return {"planner": "stub"}
    load_env_file()
    from urllib.parse import urlparse

    base = os.environ.get("LLM_BASE_URL") or DEFAULT_LLM_BASE_URL
    meta = {
        "planner": "llm",
        "model": os.environ.get("LLM_MODEL") or DEFAULT_LLM_MODEL,
        "provider_host": urlparse(base).netloc,
        # flex이면 지연 수치가 제품(표준 처리)과 다르다. 지연을 재는 실행에는 쓰지 않는다.
        "service_tier": (os.environ.get("LLM_SERVICE_TIER") or "").strip().lower() or "unset",
    }
    if planner_kind == "decisions":
        from app.decider import (GENERATE_IF_COMPOUND, GENERATE_IF_DEPENDS, GLOBAL_MIN_PROB, NO_RETRIEVAL_MIN_PROB)
        from app.generator import DEFAULT_DECISIONS_MODEL

        meta["planner"] = "decisions-hybrid"  # 분류는 Decisions API, 검색어 생성이 필요한 질문만 위의 생성형 모델
        meta["decisions_model"] = os.environ.get("DECISIONS_MODEL") or DEFAULT_DECISIONS_MODEL
        meta["thresholds"] = {
            "no_retrieval_min": NO_RETRIEVAL_MIN_PROB, "global_min": GLOBAL_MIN_PROB,
            "generate_if_depends": GENERATE_IF_DEPENDS, "generate_if_compound": GENERATE_IF_COMPOUND,
            **(thresholds or {}),
        }
    return meta


def build_planner(kind: str, thresholds: dict | None = None):
    if kind == "stub":
        return StubPlanner()
    load_env_file()
    gen = make_generator(os.environ.get("GENERATOR", "openai"))
    planner = make_planner(gen, "decisions" if kind == "decisions" else "generative")
    if kind == "decisions" and thresholds:
        for attr, value in thresholds.items():  # 평가용: 문턱 값 덮어쓰기(제품 기본값은 바뀌지 않는다)
            setattr(planner, "_" + attr, value)
    return planner


def throttled(planner, args):
    limiter = make_limiter(args)
    return planner if limiter is None else ThrottledPlanner(planner, limiter, args.est_output_tokens, args.chars_per_token)


# ---------------------------------------------------------------------------
# 기대 행동 (queries_ai_draft.jsonl 라벨 → 기대 action/scope/질의 수)
# ---------------------------------------------------------------------------

def expected_label(q: dict) -> str | None:
    """none | local | global. 정답이 정책에 달린(ambiguous) 질문과 복합(multi) 질문은 None."""
    if q.get("ambiguous") or q.get("multi"):
        return None
    if q.get("label"):
        return q["label"]
    if q["type"] in ("chitchat", "meta", "offtopic"):
        return "none"
    if q["type"] == "global":
        return "global"
    if q["type"] == "mixed":
        return q.get("intent")
    return "local"  # local, adjacent_unanswerable


def expected_query_count(q: dict) -> int | None:
    """실질 질문(라벨이 none이 아닌 부분)의 수. parts가 없으면 None."""
    parts = q.get("parts")
    if not parts:
        return None
    n = sum(1 for p in parts if p.get("label") not in (None, "none"))
    return n or None


def plan_to_dict(plan: Plan) -> dict:
    return plan.to_json()


# ---------------------------------------------------------------------------
# queries 모드
# ---------------------------------------------------------------------------

def error_detail(exc: Exception) -> dict:
    """어느 한도(분당·일일 토큰, 일일 요청)에 걸렸는지 알 수 있도록 제공자의 오류 문구와 Retry-After를 남긴다.
    조직 ID는 가리고 300자까지만 둔다. 질문 본문은 들어 있지 않다."""
    message = re.sub(r"org_\w+", "org_***", str(exc))[:300]
    headers = getattr(getattr(exc, "response", None), "headers", None)
    retry_after = headers.get("retry-after") if headers is not None else None
    return {"message": message, "retry_after": retry_after}


def load_previous_ok(path: str | None, mode: str) -> dict[str, dict]:
    """이전 결과에서 계획이 있는 항목만 key로 모은다. queries는 JSON의 all, plans는 jsonl."""
    if not path:
        return {}
    if mode == "queries":
        rows = json.loads(Path(path).read_text(encoding="utf-8")).get("all", [])
    else:
        rows = read_jsonl(path)
    return {r["key"]: r for r in rows if r.get("plan") is not None and r.get("error") is None}


def path_summary(rows: list[dict]) -> dict:
    """decisions 계획기가 만든 계획의 경로별 개수와 지연. 질문을 분류만으로 처리한 비율이 지연 이득의 상한이다.

    경로가 없는 행(생성형 계획기, 실패)은 세지 않는다. 생성형 경로의 지연에는 Decisions 호출 시간도 포함된다.
    """
    by_path: dict[str, list[float]] = defaultdict(list)
    for r in rows:
        path = (r.get("trace") or {}).get("path")
        if path and r.get("plan"):
            by_path[path].append(r["latency_s"])
    return {path: {"n": len(v), "latency_s": latency_summary(v)} for path, v in by_path.items()}


async def run_plans(
    planner,
    items: list[dict],
    concurrency: int,
    prev_ok: dict[str, dict] | None = None,
    max_consecutive_errors: int = 5,
) -> list[dict]:
    """items: {key, text, history(list[Turn])}. 각 항목의 계획과 지연을 돌려준다(실패는 error에 기록).

    prev_ok에 있는 key는 다시 호출하지 않고 그 결과를 쓴다. RateLimitError가 연속으로 나면 일일 한도로 보고
    남은 항목을 호출하지 않고 SkippedAfterRateLimit로 기록한다(다음에 --retry-from으로 이어서 돌린다).
    """
    prev_ok = prev_ok or {}
    sem = asyncio.Semaphore(concurrency)
    results: list[dict | None] = [None] * len(items)
    state = {"consecutive": 0, "aborted": False, "done": 0}
    todo = [i for i, it in enumerate(items) if it["key"] not in prev_ok]
    started = time.perf_counter()

    async def one(i: int, item: dict) -> None:
        async with sem:
            if state["aborted"]:
                results[i] = {"key": item["key"], "plan": None, "error": "SkippedAfterRateLimit", "latency_s": 0.0}
                return
            start = time.perf_counter()
            try:
                plan = await planner.plan(item["text"], item["history"])
                results[i] = {"key": item["key"], "plan": plan_to_dict(plan), "error": None}
                if plan.trace:  # decisions 계획기: 경로와 분류 확률(문턱 값을 사후에 따져 볼 수 있게 남긴다)
                    results[i]["trace"] = plan.trace
                state["consecutive"] = 0
            except Exception as exc:  # 평가 스크립트이므로 유형만 기록하고 계속한다
                results[i] = {"key": item["key"], "plan": None, "error": type(exc).__name__}
                results[i]["error_detail"] = error_detail(exc)
                if "RateLimit" in type(exc).__name__ and state["consecutive"] == 0:
                    print(f"RateLimitError: {results[i]['error_detail']}", file=sys.stderr)
                state["consecutive"] = state["consecutive"] + 1 if "RateLimit" in type(exc).__name__ else 0
                if state["consecutive"] >= max_consecutive_errors:
                    state["aborted"] = True
                    print(f"RateLimitError {max_consecutive_errors}연속: 일일 한도로 보고 남은 항목을 건너뜁니다.", file=sys.stderr)
            results[i]["latency_s"] = round(time.perf_counter() - start, 3)
            state["done"] += 1
            elapsed = time.perf_counter() - started
            eta = elapsed / state["done"] * (len(todo) - state["done"])
            print(f"[{state['done']}/{len(todo)}] {item['key']} {results[i]['error'] or 'ok'} 경과 {elapsed:.0f}s 남은 약 {eta:.0f}s", file=sys.stderr)

    await asyncio.gather(*(one(i, items[i]) for i in todo))
    for i, it in enumerate(items):
        if results[i] is None:
            results[i] = dict(prev_ok[it["key"]])
    return [r for r in results if r is not None]


def summarize_queries(rows: list[dict], results: dict[str, dict]) -> dict:
    scored, ambiguous, multi = [], [], []
    for q in rows:
        res = results.get(q["id"])
        if res is None:
            continue
        label = expected_label(q)
        (multi if q.get("multi") else ambiguous if q.get("ambiguous") else scored).append(q)

    by_type: dict[str, Counter] = defaultdict(Counter)
    confusion = Counter()
    scope_ok = scope_relaxed_ok = scope_n = 0
    scope_rescued: list[str] = []  # 엄격 기준으로는 틀렸지만 후보 허용으로 맞는 항목
    count_ok = count_n = 0
    errors = 0
    for q in scored:
        res = results[q["id"]]
        label = expected_label(q)
        expected_action = "no_retrieval" if label == "none" else "retrieve"
        if res["plan"] is None:
            errors += 1
            by_type[q["type"]]["error"] += 1
            confusion[(expected_action, "error")] += 1
            continue
        plan = res["plan"]
        got = plan["action"]
        confusion[(expected_action, got)] += 1
        by_type[q["type"]]["correct" if got == expected_action else "wrong"] += 1
        if expected_action == "retrieve" and got == "retrieve":
            scopes = {qq["scope"] for qq in plan["queries"]}
            scope_n += 1
            strict = scopes == {label}
            scope_ok += 1 if strict else 0
            candidates = set(q.get("scope_candidates") or [label])
            relaxed = strict or scopes <= candidates
            scope_relaxed_ok += 1 if relaxed else 0
            if relaxed and not strict:
                scope_rescued.append(q["id"])
        n_expected = expected_query_count(q)
        if n_expected is not None and got == "retrieve":
            count_n += 1
            count_ok += 1 if len(plan["queries"]) == n_expected else 0

    total = len(scored)
    correct = confusion[("retrieve", "retrieve")] + confusion[("no_retrieval", "no_retrieval")]
    # 가장 비싼 오류를 따로 센다: 근거가 필요한데 no_retrieval(근거 없이 답함) / 근거가 필요 없는데 retrieve(왕복·전송 낭비)
    return {
        "scored_n": total,
        "excluded": {"ambiguous": len(ambiguous), "multi": len(multi)},
        "action_accuracy": round(correct / total, 3) if total else None,
        "plan_errors": errors,
        "confusion(expected→got)": {f"{a}→{b}": n for (a, b), n in sorted(confusion.items())},
        "needed_evidence_but_skipped": confusion[("retrieve", "no_retrieval")],
        "no_evidence_needed_but_retrieved": confusion[("no_retrieval", "retrieve")],
        "scope_accuracy_among_retrieve": round(scope_ok / scope_n, 3) if scope_n else None,
        "scope_n": scope_n,
        # 사후 재라벨(scope_candidates)을 허용한 값. 라벨은 결과를 본 뒤에 바꾼 것이므로 위의 엄격 값과 함께 본다.
        "scope_accuracy_relaxed(사후 재라벨 허용)": round(scope_relaxed_ok / scope_n, 3) if scope_n else None,
        "scope_rescued_by_relabel": sorted(scope_rescued),
        "query_count_accuracy_where_parts_known": round(count_ok / count_n, 3) if count_n else None,
        "query_count_n": count_n,
        "by_type": {t: dict(c) for t, c in sorted(by_type.items())},
    }


def review_rows(rows: list[dict], results: dict[str, dict]) -> list[dict]:
    """사람이 훑어볼 표: 틀린 것, 정책 의존(ambiguous), 복합(multi), 후속 질문(재작성 품질)."""
    out = []
    for q in rows:
        res = results.get(q["id"])
        if res is None:
            continue
        label = expected_label(q)
        plan = res["plan"]
        got = plan["action"] if plan else "error"
        expected_action = None if label is None else ("no_retrieval" if label == "none" else "retrieve")
        wrong = expected_action is not None and got != expected_action
        if wrong or q.get("ambiguous") or q.get("multi") or q.get("needs_history"):
            out.append(
                {
                    "id": q["id"],
                    "text": q["text"],
                    "type": q["type"],
                    "expected": label if label else (q.get("label_candidates") or q.get("labels") or "ambiguous/multi"),
                    "got_action": got,
                    "queries": [{"text": x["text"], "scope": x["scope"], "k": x["k"]} for x in (plan["queries"] if plan else [])],
                    "reason": plan["reason"] if plan else None,
                    "resolved_query(참고 정답)": q.get("resolved_query"),
                    "wrong": wrong,
                }
            )
    return out


async def cmd_queries(args) -> None:
    rows = read_jsonl(args.queries)
    if args.limit:
        rows = rows[: args.limit]
    thresholds = decision_thresholds(args)
    planner = throttled(build_planner(args.planner, thresholds), args)
    items = [{"key": q["id"], "text": q["text"], "history": to_turns(q.get("mock_history"))} for q in rows]
    results_list = await run_plans(
        planner, items, args.concurrency, load_previous_ok(args.retry_from, "queries"), args.max_consecutive_errors
    )
    results = {r["key"]: r for r in results_list}
    summary = summarize_queries(rows, results)
    out = {
        "config": {**run_meta(args.planner, thresholds), "queries": args.queries, "k_table(server)": K_BY_QUERY_COUNT, "n": len(rows)},
        "summary": summary,
        "latency_s": latency_summary([r["latency_s"] for r in results_list if r["plan"]]),
        "paths": path_summary(results_list),
        "review": review_rows(rows, results),
        "all": results_list,
    }
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: out[k] for k in ("config", "summary", "latency_s", "paths")}, ensure_ascii=False, indent=1))
    print(f"\n상세(틀린 항목, 후속·복합·정책의존 질문의 생성 질의): {args.out} 의 review")


def cmd_rescore(args) -> None:
    """저장된 queries 결과를 현재 라벨로 다시 채점한다. LLM을 호출하지 않는다."""
    rows = read_jsonl(args.queries)
    prev = json.loads(Path(args.results).read_text(encoding="utf-8"))
    results = {r["key"]: r for r in prev["all"]}
    summary = summarize_queries(rows, results)
    print(json.dumps({"config": prev.get("config"), "summary": summary}, ensure_ascii=False, indent=1))
    if args.out:
        Path(args.out).write_text(json.dumps({"config": prev.get("config"), "summary": summary}, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------------------
# plans 모드: Qasper 단일/복합 입력의 계획만 만든다
# ---------------------------------------------------------------------------

async def cmd_plans(args) -> None:
    rows = read_jsonl(args.inputs)
    if args.limit:
        rows = rows[: args.limit]
    thresholds = decision_thresholds(args)
    planner = throttled(build_planner(args.planner, thresholds), args)
    items = [{"key": r["key"], "text": r["text"], "history": []} for r in rows]
    results = await run_plans(
        planner, items, args.concurrency, load_previous_ok(args.retry_from, "plans"), args.max_consecutive_errors
    )
    kinds = {r["key"]: r.get("kind", "single") for r in rows}
    with open(args.out, "w", encoding="utf-8") as f:
        for r in results:
            r["kind"] = kinds[r["key"]]
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    Path(args.out + ".meta.json").write_text(json.dumps(run_meta(args.planner, thresholds), ensure_ascii=False), encoding="utf-8")
    by_kind = defaultdict(list)
    for r in results:
        by_kind[r["kind"]].append(r)
    summary = {}
    for kind, rs in by_kind.items():
        ok = [r for r in rs if r["plan"]]
        summary[kind] = {
            "n": len(rs),
            "errors": len(rs) - len(ok),
            "no_retrieval": sum(1 for r in ok if r["plan"]["action"] == "no_retrieval"),
            "query_count": dict(Counter(len(r["plan"]["queries"]) for r in ok if r["plan"]["action"] == "retrieve")),
            "latency_s": latency_summary([r["latency_s"] for r in ok]),
            "paths": path_summary(rs),
        }
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print(f"\n다음: node scripts/run_planned.mjs <qasper.jsonl> {args.out} --gold first  (그리고 --gold union)")


# ---------------------------------------------------------------------------
# ping: 제공자·모델이 계획 호출을 받아주는지, 토큰 사용량(캐시 포함)과 한도 헤더를 본다
# ---------------------------------------------------------------------------

def _usage_dict(usage) -> dict:
    if usage is None:
        return {}
    details = getattr(usage, "prompt_tokens_details", None)
    out_details = getattr(usage, "completion_tokens_details", None)
    return {
        "prompt_tokens": getattr(usage, "prompt_tokens", None),
        "cached_tokens": getattr(details, "cached_tokens", None) if details is not None else None,
        "completion_tokens": getattr(usage, "completion_tokens", None),
        "reasoning_tokens": getattr(out_details, "reasoning_tokens", None) if out_details is not None else None,
    }


async def cmd_ping(args) -> None:
    """계획기와 같은 요청(프롬프트, temperature 0, max_tokens=PLANNER_MAX_TOKENS)을 --times번 보낸다.
    키는 출력하지 않는다. 같은 요청을 반복해 두 번째부터 cached_tokens가 늘어나는지도 본다."""
    from app.generator import PLANNER_MAX_TOKENS
    from app.planner import parse_plan

    load_env_file()
    gen = make_generator(os.environ.get("GENERATOR", "openai"))
    meta = run_meta("llm")
    print(json.dumps(meta, ensure_ascii=False))
    messages = build_planner_messages("이 논문의 데이터셋은 뭐야?", [])
    print(json.dumps({"request_params": gen.request_params(PLANNER_MAX_TOKENS, 0)}))  # 실제로 보내는 파라미터 이름·값(키 제외)
    for i in range(args.times):
        start = time.perf_counter()
        try:
            raw = await gen._client.chat.completions.with_raw_response.create(
                model=gen._model, messages=messages, stream=False, **gen.request_params(PLANNER_MAX_TOKENS, 0)
            )
        except Exception as exc:
            print(f"[{i + 1}] 실패: {type(exc).__name__} {error_detail(exc)}")
            return
        response = raw.parse()
        headers = {k: v for k, v in raw.headers.items() if k.lower().startswith(("x-ratelimit", "retry-after"))}
        content = response.choices[0].message.content if response.choices else ""
        try:
            plan = plan_to_dict(parse_plan(content or ""))
        except Exception as exc:
            plan = f"계획 해석 실패: {type(exc).__name__}"
        print(json.dumps({"call": i + 1, "latency_s": round(time.perf_counter() - start, 3), "usage": _usage_dict(response.usage),
                          "finish_reason": response.choices[0].finish_reason if response.choices else None,
                          "plan": plan, "ratelimit_headers": headers}, ensure_ascii=False))


# ---------------------------------------------------------------------------
# http 모드
# ---------------------------------------------------------------------------

def http_plan(base_url: str, token: str, question: str, timeout: float, limiter: RateLimiter | None = None, est_output: int = 220, chars_per_token: float = CHARS_PER_TOKEN) -> dict:
    body = json.dumps({"conversationId": "eval-" + uuid.uuid4().hex, "question": question}).encode("utf-8")
    req = urllib.request.Request(base_url + "/v1/plan", data=body, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Bearer {token}")
    if limiter is not None:
        limiter.acquire(estimate_planner_tokens(question, [], est_output, chars_per_token))
    start = time.perf_counter()
    plan_at = None
    result = {"plan": None, "error": None, "status": None}
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            result["status"] = resp.status
            buf = ""
            while True:
                piece = resp.read1(1024)  # read(n)은 n바이트가 찰 때까지 막아 plan 이벤트 시각이 스트림 끝으로 밀린다
                if not piece:
                    break
                buf += piece.decode("utf-8", errors="replace")
                while "\n\n" in buf:
                    block, buf = buf.split("\n\n", 1)
                    if block.startswith("data:"):
                        ev = json.loads(block[5:].strip())
                        if "plan" in ev and plan_at is None:
                            plan_at = time.perf_counter() - start
                            result["plan"] = ev["plan"]
                        elif "error" in ev:
                            result["error"] = "server-error-event"
    except urllib.error.HTTPError as exc:
        result["status"] = exc.code
        result["error"] = f"http-{exc.code}"
    except Exception as exc:
        result["error"] = type(exc).__name__
    if limiter is not None and (result["plan"] or {}).get("action") == "no_retrieval":
        limiter.charge(DIRECT_ANSWER_TOKENS)  # 서버가 같은 스트림에서 직접 답변을 한 번 더 생성했다
    result["plan_latency_s"] = None if plan_at is None else round(plan_at, 3)
    result["total_latency_s"] = round(time.perf_counter() - start, 3)
    return result


def cmd_http(args) -> None:
    rows = [q for q in read_jsonl(args.queries) if not q.get("needs_history")]
    if args.limit:
        rows = rows[: args.limit]
    base = args.base_url.rstrip("/")
    req = urllib.request.Request(base + "/v1/session", method="POST")
    token = json.loads(urllib.request.urlopen(req, timeout=15).read())["token"]
    kept: dict[str, dict] = {}
    if args.retry_from:
        # 이전 결과에서 계획이 있는 항목은 그대로 두고, 실패한 항목(error가 있거나 plan이 없음)만 다시 돌린다.
        prev = json.loads(Path(args.retry_from).read_text(encoding="utf-8")).get("all", [])
        kept = {o["id"]: o for o in prev if o.get("error") is None and o.get("plan") is not None}
        rows = [q for q in rows if q["id"] not in kept]
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        limiter = make_limiter(args)
        outs = list(pool.map(lambda q: http_plan(base, token, q["text"], args.timeout, limiter, args.est_output_tokens, args.chars_per_token), rows))
    for q, o in zip(rows, outs):
        o["id"] = q["id"]
    outs = list(kept.values()) + outs
    ok = [o for o in outs if o["plan"]]
    failed = [o for o in outs if not o["plan"]]
    summary = {
        "n": len(outs),
        "plan_ok": len(ok),
        "fallback_rate(계획 실패)": round(len(failed) / len(outs), 3) if outs else None,
        "failure_kinds": dict(Counter(o["error"] for o in failed)),
        "plan_latency_s(서버가 plan 이벤트를 보내기까지)": latency_summary([o["plan_latency_s"] for o in ok]),
        "total_latency_s(직접 답변 포함)": latency_summary([o["total_latency_s"] for o in ok]),
        "note": "서버 PLAN_TIMEOUT_SECONDS(기본 3.5)·클라이언트 PLAN_TIMEOUT_MS(4000) 대비 p95를 본다. 필요한 값은 이 결과로 다시 정한다.",
    }
    Path(args.out).write_text(json.dumps({"summary": summary, "all": outs}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    ping = sub.add_parser("ping", help="제공자·모델이 계획 호출을 받는지, 캐시·한도 헤더 확인")
    ping.add_argument("--times", type=int, default=2)
    for sp in (ping,):
        sp.add_argument("--llm-model", help="LLM_MODEL 환경변수 대신(키는 항상 환경변수 LLM_API_KEY)")
        sp.add_argument("--llm-base-url", help="LLM_BASE_URL 환경변수 대신")
    rescore = sub.add_parser("rescore", help="저장된 queries 결과를 현재 라벨로 다시 채점(LLM 호출 없음)")
    rescore.add_argument("--results", required=True)
    rescore.add_argument("--queries", required=True)
    rescore.add_argument("--out")
    for name in ("queries", "plans", "http"):
        p = sub.add_parser(name)
        p.add_argument("--out", required=True)
        p.add_argument("--concurrency", type=int, default=1)
        p.add_argument("--rpm", type=int, default=25, help="분당 요청 수 상한(기본 25, Groq 무료 30의 여유)")
        p.add_argument("--tpm", type=int, default=7000, help="분당 추정 토큰 상한(기본 7000, Groq 무료 8K의 여유)")
        p.add_argument("--est-output-tokens", type=int, default=220, help="호출당 출력(추론 포함) 토큰. 사용자 실측 약 220")
        p.add_argument("--chars-per-token", type=float, default=CHARS_PER_TOKEN, help="입력 글자 수를 토큰으로 바꾸는 비율")
        p.add_argument("--no-throttle", action="store_true")
        p.add_argument("--max-consecutive-errors", type=int, default=5)
        p.add_argument("--retry-from", help="이전 결과. 계획이 있는 항목은 유지하고 실패·건너뜀 항목만 다시 돌려 합친다.")
        p.add_argument("--limit", type=int, default=0)
        p.add_argument("--planner", choices=["llm", "stub", "decisions"], default="llm",
                       help="decisions: 분류는 Decisions API, 이전 대화 의존·복합 질문만 생성형(PLANNER_MODE=decisions와 같은 구성)")
        if name != "http":
            for flag, helptext in (("--th-no", "P(no_retrieval)가 이 이상이면 검색 생략"), ("--th-global", "P(global)이 이 이상이면 global"),
                                   ("--th-depends", "이전 대화 의존 확률이 이 이상이면 생성형"), ("--th-compound", "복합 질문 확률이 이 이상이면 생성형")):
                p.add_argument(flag, type=float, default=None, help=helptext + " (decisions 전용, 기본은 코드의 임시 값)")
        if name != "http":  # http는 서버가 호출하므로 서버 환경의 설정을 따른다
            p.add_argument("--llm-model", help="LLM_MODEL 환경변수 대신(키는 항상 환경변수 LLM_API_KEY)")
            p.add_argument("--llm-base-url", help="LLM_BASE_URL 환경변수 대신")
        if name == "plans":
            p.add_argument("--inputs", required=True)
        else:
            p.add_argument("--queries", required=True)
        if name == "http":
            p.add_argument("--base-url", required=True)
            p.add_argument("--timeout", type=float, default=30)
    args = ap.parse_args()
    if getattr(args, "llm_model", None):
        os.environ["LLM_MODEL"] = args.llm_model
    if getattr(args, "llm_base_url", None):
        os.environ["LLM_BASE_URL"] = args.llm_base_url
    if args.cmd == "ping":
        asyncio.run(cmd_ping(args))
    elif args.cmd == "rescore":
        cmd_rescore(args)
    elif args.cmd == "queries":
        asyncio.run(cmd_queries(args))
    elif args.cmd == "plans":
        asyncio.run(cmd_plans(args))
    else:
        cmd_http(args)


if __name__ == "__main__":
    main()
