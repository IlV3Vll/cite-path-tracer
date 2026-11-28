import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_TIMEOUT_MS, describePlanFallback, requestPlan } from "../src/lib/chat/ragClient.ts";

/*
 * requestPlan의 제한 시간과 401 복구. 가짜 fetch로 서버를 흉내 낸다(실제 서버·네트워크 없음).
 * 세션 토큰은 모듈 안에 캐시되므로 테스트마다 다른 baseUrl을 쓴다.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RETRIEVE_SSE =
  'data: {"plan":{"action":"retrieve","queries":[{"id":"q1","text":"main topic","scope":"global","k":5}],"reason":"r"}}\n\n' +
  'data: {"done":true}\n\n';

/** abort 신호를 지키는 가짜 fetch 응답 지연. 실제 fetch처럼 중단 사유(`signal.reason`)로 거절한다(`AbortSignal.timeout`이면 TimeoutError). */
function delayed<T>(ms: number, signal: AbortSignal | null | undefined, make: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => resolve(make()), ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

interface FakeServer {
  validTokens: Set<string>;
  planDelayMs: number;
  rejectDelayMs: number;
  sessionDelayMs: number;
  planBody: string;
  hangPlan: boolean;
  calls: string[];
}

function installFakeServer(overrides: Partial<FakeServer> = {}): FakeServer {
  const server: FakeServer = {
    validTokens: new Set(),
    planDelayMs: 0,
    rejectDelayMs: 0,
    sessionDelayMs: 0,
    planBody: RETRIEVE_SSE,
    hangPlan: false,
    calls: [],
    ...overrides,
  };
  let counter = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url).pathname;
    if (path === "/v1/session") {
      server.calls.push("session");
      return delayed(server.sessionDelayMs, init?.signal, () => {
        const token = `tok-${++counter}`;
        server.validTokens.add(token);
        return new Response(JSON.stringify({ token }), { status: 200 });
      });
    }
    const token = String((init?.headers as Record<string, string>)?.Authorization ?? "").replace("Bearer ", "");
    if (!server.validTokens.has(token)) {
      server.calls.push("plan-401");
      return delayed(server.rejectDelayMs, init?.signal, () => new Response("{}", { status: 401 }));
    }
    server.calls.push("plan");
    if (server.hangPlan) return delayed(60_000, init?.signal, () => new Response(""));
    return delayed(
      server.planDelayMs,
      init?.signal,
      () => new Response(server.planBody, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    );
  }) as typeof fetch;
  return server;
}

const noopCallbacks = { onChunk: () => {} };

test("정상: 계획을 받으면 retrieve를 돌려준다", async () => {
  installFakeServer();
  const outcome = await requestPlan({
    conversationId: "c1",
    question: "이 논문의 주제가 뭐야?",
    callbacks: noopCallbacks,
    baseUrl: "http://t1.test",
    timeoutMs: 500,
  });
  assert.equal(outcome.kind, "retrieve");
  if (outcome.kind === "retrieve") assert.equal(outcome.plan.queries[0].scope, "global");
});

test("401 복구: 재발급 시간은 계획 제한 시간에 들어가지 않는다(관찰된 실패의 재현)", async () => {
  // 서버 재시작 뒤 첫 질문: 이전 토큰이 거절되고(70ms), 새 세션을 받는 데 70ms. 합계 140ms는 제한 시간(100ms)을 넘지만
  // 각 시도와 각 세션 발급은 100ms 안이다. 이전 구현은 전체를 한 타이머로 재서 시간 초과로 질문 그대로 검색이 되었다.
  const server = installFakeServer({ rejectDelayMs: 70, sessionDelayMs: 70, planDelayMs: 10 });
  // 먼저 토큰을 한 번 받아 둔다(저장된 토큰이 있는 상태).
  const first = await requestPlan({
    conversationId: "c2",
    question: "처음 질문",
    callbacks: noopCallbacks,
    baseUrl: "http://t2.test",
    timeoutMs: 500,
  });
  assert.equal(first.kind, "retrieve");
  server.validTokens.clear(); // 서버 재시작: 토큰이 모두 사라진다.
  server.calls.length = 0;

  const outcome = await requestPlan({
    conversationId: "c2",
    question: "재시작 뒤 첫 질문",
    callbacks: noopCallbacks,
    baseUrl: "http://t2.test",
    timeoutMs: 100,
  });
  assert.equal(outcome.kind, "retrieve");
  assert.deepEqual(server.calls, ["plan-401", "session", "plan"]);
});

test("복구 뒤의 계획 요청도 온전한 제한 시간을 갖고, 그래도 늦으면 timeout으로 대체한다", async () => {
  const server = installFakeServer({ planDelayMs: 300 });
  const started = Date.now();
  const outcome = await requestPlan({
    conversationId: "c3",
    question: "늦는 계획",
    callbacks: noopCallbacks,
    baseUrl: "http://t3.test",
    timeoutMs: 80,
  });
  assert.deepEqual(outcome, { kind: "fallback", reason: "timeout" });
  assert.ok(Date.now() - started < 250, "제한 시간 안에 포기해야 한다");
  assert.ok(server.calls.includes("plan"));
});

test("세션 발급이 멈추면 제한 시간 뒤 timeout으로 대체한다", async () => {
  installFakeServer({ sessionDelayMs: 60_000 });
  const outcome = await requestPlan({
    conversationId: "c4",
    question: "세션이 안 열린다",
    callbacks: noopCallbacks,
    baseUrl: "http://t4.test",
    timeoutMs: 80,
  });
  assert.deepEqual(outcome, { kind: "fallback", reason: "timeout" });
});

test("서버가 계획 대신 오류 이벤트를 보내면 fallback(server-error)", async () => {
  installFakeServer({ planBody: 'data: {"error":"검색 계획을 만들지 못했습니다."}\n\n' });
  const outcome = await requestPlan({
    conversationId: "c5",
    question: "q",
    callbacks: noopCallbacks,
    baseUrl: "http://t5.test",
    timeoutMs: 500,
  });
  assert.deepEqual(outcome, { kind: "fallback", reason: "server-error" });
});

test("계획 본문이 이상하면 invalid-or-missing-plan", async () => {
  installFakeServer({ planBody: 'data: {"plan":{"action":"unknown"}}\n\n' });
  const outcome = await requestPlan({
    conversationId: "c5b",
    question: "q",
    callbacks: noopCallbacks,
    baseUrl: "http://t5b.test",
    timeoutMs: 500,
  });
  assert.deepEqual(outcome, { kind: "fallback", reason: "invalid-or-missing-plan" });
});

test("서버에 닿지 못하면 request-failed", async () => {
  globalThis.fetch = (async () => {
    await sleep(1);
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const outcome = await requestPlan({
    conversationId: "c6",
    question: "q",
    callbacks: noopCallbacks,
    baseUrl: "http://t6.test",
    timeoutMs: 500,
  });
  assert.deepEqual(outcome, { kind: "fallback", reason: "request-failed", detail: "fetch failed" });
});

test("대체 사유 문구: 질문 내용 없이 원인만 담는다", () => {
  assert.match(describePlanFallback({ reason: "timeout" }), /제한 시간/);
  assert.match(describePlanFallback({ reason: "request-failed", detail: "서버 응답 에러 (404): Not Found" }), /404/);
  assert.match(describePlanFallback({ reason: "server-error" }), /plan failed/);
  assert.match(describePlanFallback({ reason: "invalid-or-missing-plan" }), /해석/);
});

test("근거 불필요 계획이면 같은 스트림의 직접 답변을 제한 시간 없이 읽는다", async () => {
  installFakeServer({
    planBody:
      'data: {"plan":{"action":"no_retrieval","queries":[],"reason":"일반 개념"}}\n\n' +
      'data: {"chunk":"안녕"}\n\ndata: {"chunk":"하세요"}\n\ndata: {"done":true}\n\n',
  });
  let answer = "";
  const outcome = await requestPlan({
    conversationId: "c7",
    question: "BLEU가 뭐야?",
    callbacks: { onChunk: (c) => (answer += c) },
    baseUrl: "http://t7.test",
    timeoutMs: 500,
  });
  assert.equal(outcome.kind, "direct");
  assert.equal(answer, "안녕하세요");
});

test("401로 세션을 새로 받으면 onSessionReset을 한 번 알리고, 정상 요청에서는 알리지 않는다", async () => {
  const server = installFakeServer();
  let resets = 0;
  const callbacks = { onChunk: () => {}, onSessionReset: () => void resets++ };
  const first = await requestPlan({ conversationId: "c8", question: "q1", callbacks, baseUrl: "http://t8.test", timeoutMs: 500 });
  assert.equal(first.kind, "retrieve");
  assert.equal(resets, 0, "처음 세션을 받는 것은 이력 소실이 아니다");
  const again = await requestPlan({ conversationId: "c8", question: "q2", callbacks, baseUrl: "http://t8.test", timeoutMs: 500 });
  assert.equal(again.kind, "retrieve");
  assert.equal(resets, 0, "토큰이 유효하면 알리지 않는다");

  server.validTokens.clear(); // 서버 재시작
  const afterRestart = await requestPlan({ conversationId: "c8", question: "q3", callbacks, baseUrl: "http://t8.test", timeoutMs: 500 });
  assert.equal(afterRestart.kind, "retrieve");
  assert.equal(resets, 1);
});

test("클라이언트 계획 제한 시간은 서버 기본값(8초)보다 1.5초 이상 길다", () => {
  // 서버가 먼저 끊고 오류 이벤트를 보내야 사유가 timeout이 아니라 server-error로 구분된다(server/app/main.py의 DEFAULT_PLAN_TIMEOUT_SECONDS).
  const serverDefaultMs = 8000;
  assert.ok(PLAN_TIMEOUT_MS >= serverDefaultMs + 1500);
});
