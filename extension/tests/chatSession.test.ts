import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STORED_CHARS,
  MAX_STORED_MESSAGES,
  SESSION_VERSION,
  buildSnapshot,
  parseStoredSession,
  type StoredMessage,
} from "../src/lib/chat/chatSession.ts";

const evidence = (n: number) => ({
  evidenceId: `T1E${n}`,
  paperId: "1706.03762",
  paperTitle: "Attention Is All You Need",
  chunkId: `S${n}_p0`,
  sectionHeading: "Abstract",
  rank: n,
  score: 0.79,
  preview: "본문 앞부분",
});

const messages: StoredMessage[] = [
  { id: "welcome", role: "bot", content: "환영" },
  { id: "user_1", role: "user", content: "주제가 뭐야?" },
  {
    id: "bot_1",
    role: "bot",
    content: "Transformer입니다. [근거 T1E1]",
    evidence: [evidence(1), { ...evidence(2), source: "abstract" }],
    evidenceSent: true,
    searchQueries: ["main topic"],
    planFallback: true,
    planFallbackReason: "계획 응답이 제한 시간 안에 오지 않음",
  },
];
const nodes = [{ paperId: "1706.03762", title: "Attention", url: "https://arxiv.org/html/1706.03762v7", visitedAt: 1 }];

test("스냅샷: 환영 메시지는 빼고, 나머지는 그대로 저장하며, 복원하면 같은 값이 나온다", () => {
  const snap = buildSnapshot({ conversationId: "c1", turn: 1, messages, trailNodes: nodes, now: 123 });
  assert.ok(snap);
  assert.equal(snap.version, SESSION_VERSION);
  assert.deepEqual(snap.messages.map((m) => m.id), ["user_1", "bot_1"]);
  // JSON을 거쳐도(저장소 직렬화) 같은 값으로 복원된다.
  const restored = parseStoredSession(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(restored, snap);
});

test("스냅샷: 생성 중인 메시지(excludeIds)는 저장하지 않는다", () => {
  const snap = buildSnapshot({
    conversationId: "c1",
    turn: 0,
    messages: [...messages, { id: "bot_2", role: "bot", content: "" }],
    trailNodes: nodes,
    excludeIds: new Set(["bot_2"]),
    now: 1,
  });
  assert.deepEqual(snap?.messages.map((m) => m.id), ["user_1", "bot_1"]);
});

test("스냅샷: 저장할 메시지도 Trail도 없으면 null(저장소를 비운다)", () => {
  assert.equal(buildSnapshot({ conversationId: "c", turn: 0, messages: [messages[0]], trailNodes: [], now: 1 }), null);
  // 메시지는 없어도 Trail이 있으면 저장한다.
  assert.ok(buildSnapshot({ conversationId: "c", turn: 0, messages: [messages[0]], trailNodes: nodes, now: 1 }));
});

test("스냅샷: 메시지 수 상한을 넘으면 오래된 것부터 버린다", () => {
  const many: StoredMessage[] = Array.from({ length: MAX_STORED_MESSAGES + 30 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? "user" : "bot",
    content: `내용 ${i}`,
  }));
  const snap = buildSnapshot({ conversationId: "c", turn: 5, messages: many, trailNodes: [], now: 1 });
  assert.equal(snap?.messages.length, MAX_STORED_MESSAGES);
  assert.equal(snap?.messages[0].id, "m30");
  assert.equal(snap?.messages.at(-1)?.id, `m${MAX_STORED_MESSAGES + 29}`);
});

test("스냅샷: 크기 상한을 넘으면 오래된 메시지부터 줄이고 최신 메시지는 남긴다", () => {
  const big = "가".repeat(200_000);
  const heavy: StoredMessage[] = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, role: "bot", content: `${i}:${big}` }));
  const snap = buildSnapshot({ conversationId: "c", turn: 0, messages: heavy, trailNodes: [], now: 1 });
  assert.ok(snap);
  assert.ok(JSON.stringify(snap).length <= MAX_STORED_CHARS);
  assert.equal(snap.messages.at(-1)?.id, "m19");
  assert.ok(snap.messages.length < 20);
});

const valid = () => ({
  version: SESSION_VERSION,
  conversationId: "c1",
  turn: 2,
  messages: [{ id: "u", role: "user", content: "질문" }],
  trailNodes: [{ paperId: "p", visitedAt: 5 }],
  savedAt: 9,
});

test("복원: 버전·모양이 다르면 null", () => {
  assert.equal(parseStoredSession(undefined), null);
  assert.equal(parseStoredSession("문자열"), null);
  assert.equal(parseStoredSession({ ...valid(), version: 99 }), null);
  assert.equal(parseStoredSession({ ...valid(), conversationId: "" }), null);
  assert.equal(parseStoredSession({ ...valid(), turn: -1 }), null);
  assert.equal(parseStoredSession({ ...valid(), turn: 1.5 }), null);
  assert.equal(parseStoredSession({ ...valid(), messages: "x" }), null);
  assert.ok(parseStoredSession(valid()));
});

test("복원: 잘못된 메시지·근거·Trail 항목은 하나씩 버리고 나머지는 살린다", () => {
  const dirty = {
    ...valid(),
    messages: [
      { id: "ok", role: "bot", content: "정상", evidence: [evidence(1), { evidenceId: "T1E2" }, "이상한값"] },
      { id: "no-content", role: "bot" },
      { id: "bad-role", role: "system", content: "x" },
      null,
      { id: "ok", role: "bot", content: "중복 id" },
      { id: "extra", role: "user", content: "필드 정리", isAdmin: true, evidenceSent: "yes" },
    ],
    trailNodes: [{ paperId: "p", visitedAt: 1, url: "https://arxiv.org/html/p" }, { paperId: "", visitedAt: 1 }, { visitedAt: 2 }],
  };
  const restored = parseStoredSession(dirty);
  assert.ok(restored);
  assert.deepEqual(restored.messages.map((m) => m.id), ["ok", "extra"]);
  assert.equal(restored.messages[0].evidence?.length, 1);
  // 알 수 없는 필드와 잘못된 타입의 플래그는 걸러진다.
  assert.deepEqual(restored.messages[1], { id: "extra", role: "user", content: "필드 정리" });
  assert.deepEqual(restored.trailNodes.map((n) => n.paperId), ["p"]);
});

test("복원: 근거의 인용 문헌은 유지하되 http(s)가 아닌 링크와 형식이 틀린 항목은 버린다", () => {
  const withRefs = {
    ...evidence(1),
    references: [
      { refKey: "b1", title: "Good", authors: ["A", "B", "C", "D"], year: "2017", link: "https://arxiv.org/abs/1409.0473" },
      { refKey: "b2", number: "23", title: "Bad scheme", authors: [], link: "javascript:alert(1)" },
      { refKey: "b4", number: "<b>3</b>", title: "Bad number", authors: [] },
      { refKey: "b3", title: "" },
      { title: "키 없음" },
      "이상한값",
    ],
  };
  const restored = parseStoredSession({ ...valid(), messages: [{ id: "m", role: "bot", content: "x", evidence: [withRefs] }] });
  const refs = restored?.messages[0].evidence?.[0].references;
  assert.deepEqual(refs, [
    { refKey: "b1", title: "Good", authors: ["A", "B", "C"], year: "2017", link: "https://arxiv.org/abs/1409.0473" },
    { refKey: "b2", number: "23", title: "Bad scheme", authors: [] },
    { refKey: "b4", title: "Bad number", authors: [] },
  ]);
  // 인용 문헌이 없는 이전 형식 기록도 그대로 복원된다.
  const old = parseStoredSession({ ...valid(), messages: [{ id: "m", role: "bot", content: "x", evidence: [evidence(1)] }] });
  assert.equal("references" in (old?.messages[0].evidence?.[0] ?? {}), false);
});

test("복원: 인용 문헌의 arXiv ID는 신형 ID 형식일 때만 유지한다", () => {
  const withRefs = {
    ...evidence(1),
    references: [
      { refKey: "b1", title: "Good id", authors: [], arxivId: "1409.0473" },
      { refKey: "b2", title: "Bad id", authors: [], arxivId: "cs/0601001" },
      { refKey: "b3", title: "Injected", authors: [], arxivId: "1409.0473<script>" },
    ],
  };
  const restored = parseStoredSession({ ...valid(), messages: [{ id: "m", role: "bot", content: "x", evidence: [withRefs] }] });
  const refs = restored?.messages[0].evidence?.[0].references;
  assert.deepEqual(refs?.map((r) => r.arxivId), ["1409.0473", undefined, undefined]);
});
