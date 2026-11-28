import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_QUERY_K,
  GLOBAL_ABSTRACT_MAX,
  MAX_PLAN_QUERIES,
  executePlan,
  mergeByRank,
  parsePlan,
  selectAbstractContexts,
  type QueryPlan,
} from "../src/lib/chat/queryPlan.ts";
import { MAX_EVIDENCE, buildChatPayload } from "../src/lib/chat/chatPayload.ts";
import { consumeSse } from "../src/lib/chat/sse.ts";
import type { RetrievedContext } from "../src/lib/retrieval/types.ts";

function ctx(chunkId: string, over: Partial<RetrievedContext> = {}): RetrievedContext {
  return {
    paperId: "p1",
    chunkId,
    text: `text of ${chunkId}`,
    referenceIds: [],
    score: 0.5,
    rank: 1,
    ...over,
  };
}

const ids = (list: RetrievedContext[]) => list.map((c) => c.chunkId);

test("parsePlan: retrieve 계획을 검증하고 정규화한다", () => {
  const plan = parsePlan({
    action: "retrieve",
    queries: [
      { id: "q1", text: "  학습률  ", scope: "local", k: 5 },
      { text: "전체 기여", scope: "global", k: 3 },
    ],
    reason: "r",
  });
  assert.ok(plan);
  assert.equal(plan.action, "retrieve");
  assert.deepEqual(
    plan.queries.map((q) => [q.id, q.text, q.scope, q.k]),
    [
      ["q1", "학습률", "local", 5],
      ["q2", "전체 기여", "global", 3],
    ]
  );
});

test("parsePlan: no_retrieval은 질의를 비운다", () => {
  const plan = parsePlan({ action: "no_retrieval", queries: [{ text: "x" }], reason: "일반 개념" });
  assert.deepEqual(plan, { action: "no_retrieval", queries: [], reason: "일반 개념" });
});

test("parsePlan: 잘못된 계획은 null(→ 기존 검색으로 대체)", () => {
  for (const bad of [
    null,
    "retrieve",
    [],
    {},
    { action: "search", queries: [] },
    { action: "retrieve" },
    { action: "retrieve", queries: [] },
    { action: "retrieve", queries: [{ text: "  " }, { scope: "local" }, "x", null] },
  ]) {
    assert.equal(parsePlan(bad), null, JSON.stringify(bad));
  }
});

test("parsePlan: k는 정수 1 이상으로 제한하고 이상하면 기본값, scope 오류는 local", () => {
  const plan = parsePlan({
    action: "retrieve",
    queries: [
      { text: "a", k: 99 },
      { text: "b", k: 0 },
      { text: "c", k: 2.5 },
      { text: "d", k: "5", scope: "weird" },
    ],
  });
  assert.ok(plan);
  assert.deepEqual(
    plan.queries.map((q) => q.k),
    [MAX_EVIDENCE, DEFAULT_QUERY_K, DEFAULT_QUERY_K, DEFAULT_QUERY_K]
  );
  assert.equal(plan.queries[3].scope, "local");
});

test("parsePlan: 질의 수 상한과 중복 제거, 긴 질의 절단", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ text: `q${i}` }));
  const plan = parsePlan({ action: "retrieve", queries: [...many, { text: "q0" }] });
  assert.ok(plan);
  assert.equal(plan.queries.length, MAX_PLAN_QUERIES);
  const long = parsePlan({ action: "retrieve", queries: [{ text: "가".repeat(900) }] });
  assert.equal(long?.queries[0].text.length, 500);
});

test("mergeByRank: 순위 교대로 합치고 중복 chunk는 한 번만 담는다", () => {
  const a = [ctx("a1"), ctx("a2"), ctx("a3")];
  const b = [ctx("b1"), ctx("a2"), ctx("b3")];
  const merged = mergeByRank([a, b]);
  assert.deepEqual(ids(merged), ["a1", "b1", "a2", "a3", "b3"]);
  assert.deepEqual(merged.map((c) => c.rank), [1, 2, 3, 4, 5]);
});

test("mergeByRank: 상한에서 멈추고, 질의 간 균형을 유지한다", () => {
  const a = Array.from({ length: 8 }, (_, i) => ctx(`a${i}`));
  const b = Array.from({ length: 8 }, (_, i) => ctx(`b${i}`));
  const merged = mergeByRank([a, b], 6);
  assert.deepEqual(ids(merged), ["a0", "b0", "a1", "b1", "a2", "b2"]);
  assert.equal(mergeByRank([a, b]).length, MAX_EVIDENCE);
  assert.deepEqual(mergeByRank([]), []);
});

test("mergeByRank: 다른 논문의 같은 chunkId는 다른 chunk다", () => {
  const merged = mergeByRank([[ctx("S1_p0", { paperId: "p1" })], [ctx("S1_p0", { paperId: "p2" })]]);
  assert.equal(merged.length, 2);
});

test("selectAbstractContexts: Abstract 섹션만, 현재 논문 우선, 상한 적용", () => {
  const chunks = [
    { paperId: "old", chunkId: "A_p0", section: "Abstract", text: "old abstract", referenceIds: [] },
    { paperId: "cur", chunkId: "I_p0", section: "Introduction", text: "intro", referenceIds: [] },
    { paperId: "cur", chunkId: "A_p0", section: "abstract", text: "cur abstract 1", referenceIds: ["b1"] },
    { paperId: "cur", chunkId: "A_p1", section: "Abstract", text: "cur abstract 2", referenceIds: [] },
    { paperId: "cur", chunkId: "A_p2", section: "Abstract", text: "   ", referenceIds: [] },
    { paperId: "x", chunkId: "A_p0", section: "Abstract", text: "x abstract", referenceIds: [] },
  ];
  const picked = selectAbstractContexts(chunks, ["cur", "old"]);
  assert.deepEqual(
    picked.map((c) => `${c.paperId}/${c.chunkId}`),
    ["cur/A_p0", "cur/A_p1", "old/A_p0"]
  );
  assert.ok(picked.every((c) => c.source === "abstract" && c.score === 0));
  assert.equal(selectAbstractContexts(chunks, ["cur", "old"], 1).length, 1);
  assert.ok(GLOBAL_ABSTRACT_MAX >= 1);
});

function planOf(queries: Array<[string, "local" | "global", number]>): QueryPlan {
  return {
    action: "retrieve",
    reason: "",
    queries: queries.map(([text, scope, k], i) => ({ id: `q${i + 1}`, text, scope, k })),
  };
}

test("executePlan: 질의마다 자기 k로 검색하고 합친다(복합 질문)", async () => {
  const calls: Array<[string, number]> = [];
  const retrieve = async (text: string, k: number) => {
    calls.push([text, k]);
    return Array.from({ length: k }, (_, i) => ctx(`${text}-${i}`));
  };
  const result = await executePlan(
    planOf([
      ["메서드", "local", 5],
      ["실험", "local", 5],
    ]),
    { retrieve, abstracts: [] }
  );
  assert.deepEqual(calls, [
    ["메서드", 5],
    ["실험", 5],
  ]);
  assert.equal(result.contexts.length, 10);
  assert.deepEqual(ids(result.contexts).slice(0, 4), ["메서드-0", "실험-0", "메서드-1", "실험-1"]);
  assert.deepEqual(result.perQuery.map((q) => q.found), [5, 5]);
});

test("executePlan: global 질의는 초록을 앞에 붙이고, local 질의에는 붙이지 않는다", async () => {
  const abstracts = selectAbstractContexts(
    [{ paperId: "p1", chunkId: "A_p0", section: "Abstract", text: "abstract text", referenceIds: [] }],
    ["p1"]
  );
  const retrieve = async (text: string, k: number) =>
    Array.from({ length: k }, (_, i) => ctx(`${text}-${i}`));
  const global = await executePlan(planOf([["기여", "global", 2]]), { retrieve, abstracts });
  assert.deepEqual(ids(global.contexts), ["A_p0", "기여-0", "기여-1"]);
  assert.equal(global.contexts[0].source, "abstract");
  const local = await executePlan(planOf([["수치", "local", 2]]), { retrieve, abstracts });
  assert.deepEqual(ids(local.contexts), ["수치-0", "수치-1"]);
});

test("executePlan: 겹치는 결과와 초록은 한 번만, 총량은 상한 이하", async () => {
  const abstracts = selectAbstractContexts(
    [{ paperId: "p1", chunkId: "A_p0", section: "Abstract", text: "abstract text", referenceIds: [] }],
    ["p1"]
  );
  const retrieve = async (_t: string, k: number) =>
    Array.from({ length: k }, (_, i) => ctx(`shared-${i}`));
  const result = await executePlan(
    planOf([
      ["a", "global", 5],
      ["b", "global", 5],
      ["c", "local", 5],
    ]),
    { retrieve, abstracts }
  );
  const list = ids(result.contexts);
  assert.equal(new Set(list).size, list.length);
  assert.ok(list.length <= MAX_EVIDENCE);
  assert.equal(list.filter((c) => c === "A_p0").length, 1);
});

test("executePlan 결과는 buildChatPayload로 그대로 보낼 수 있다(근거 ID 연속, 한도 이내)", async () => {
  const retrieve = async (text: string, k: number) =>
    Array.from({ length: k }, (_, i) => ctx(`${text}-${i}`));
  const { contexts } = await executePlan(
    planOf([
      ["a", "local", 5],
      ["b", "local", 5],
      ["c", "local", 5],
    ]),
    { retrieve, abstracts: [] }
  );
  const payload = buildChatPayload({
    conversationId: "conv-00000001",
    question: "질문",
    turn: 2,
    contexts,
    referencesByPaper: new Map(),
  });
  assert.equal(payload.evidence.length, MAX_EVIDENCE);
  assert.equal(payload.evidence[0].evidenceId, "T2E1");
  assert.equal(payload.evidence[9].evidenceId, "T2E10");
});

test("SSE: plan 이벤트를 읽고, 알 수 없는 이벤트는 무시한다", () => {
  const buffer =
    'data: {"plan":{"action":"retrieve","queries":[{"text":"q"}]}}\n\n' +
    'data: {"chunk":"안녕"}\n\n' +
    'data: {"plan":"문자열은 계획이 아니다"}\n\n' +
    'data: {"done":true}\n\n' +
    'data: {"chunk":"미완';
  const { events, rest } = consumeSse(buffer);
  assert.deepEqual(events.map((e) => e.kind), ["plan", "chunk", "done"]);
  assert.equal(rest, 'data: {"chunk":"미완');
  const first = events[0];
  assert.ok(first.kind === "plan");
  assert.equal(parsePlan(first.plan)?.queries[0].text, "q");
});
