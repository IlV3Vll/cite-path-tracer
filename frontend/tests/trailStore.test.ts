import { test } from "node:test";
import assert from "node:assert/strict";
import { SESSION_VERSION, type StoredMessage, type StoredSession } from "../src/lib/chat/chatSession.ts";
import {
  MemoryTrailBackend,
  TRAIL_RECORD_VERSION,
  TrailStore,
  buildTrailRecord,
  isEmptyTrail,
  parseTrailRecord,
  summarizeTrail,
  trailRecordFromSession,
  SUMMARY_TITLE_CHARS,
  type TrailRecord,
} from "../src/lib/chat/trailStore.ts";

const messages: StoredMessage[] = [
  { id: "welcome", role: "bot", content: "환영" },
  { id: "user_1", role: "user", content: "주제가 뭐야?" },
  { id: "bot_1", role: "bot", content: "Transformer입니다.", evidenceSent: true },
  { id: "bot_2", role: "bot", content: "생성 중" },
];
const confirmed = { paperId: "1706.03762", title: "Attention", url: "https://arxiv.org/html/1706.03762v7", visitedAt: 10 };
const tentative = { paperId: "2401.00001", visitedAt: 20, tentative: true as const };

function build(overrides: Partial<Parameters<typeof buildTrailRecord>[0]> = {}): TrailRecord {
  return buildTrailRecord({
    conversationId: "c1",
    turn: 1,
    messages,
    trailNodes: [confirmed, tentative],
    excludeIds: new Set(["bot_2"]),
    createdAt: 100,
    now: 200,
    ...overrides,
  });
}

function record(id: string, updatedAt: number, content = true): TrailRecord {
  return {
    version: TRAIL_RECORD_VERSION,
    id,
    createdAt: 1,
    updatedAt,
    turn: content ? 1 : 0,
    messages: content ? [{ id: "user_1", role: "user", content: `질문 ${id}` }] : [],
    nodes: content ? [{ paperId: "p1", visitedAt: 1 }] : [],
  };
}

test("레코드 만들기: id는 대화 키와 같고, 환영·생성 중 메시지와 잠정 노드는 저장하지 않는다", () => {
  const r = build();
  assert.equal(r.version, TRAIL_RECORD_VERSION);
  assert.equal(r.id, "c1");
  assert.equal(r.createdAt, 100);
  assert.equal(r.updatedAt, 200);
  assert.equal(r.turn, 1);
  assert.deepEqual(r.messages.map((m) => m.id), ["user_1", "bot_1"]);
  assert.deepEqual(r.nodes, [confirmed]);
});

test("레코드 만들기: 저장할 내용이 없어도 빈 레코드를 돌려준다(잠정 노드만 있는 새 Trail)", () => {
  const r = build({ messages: [messages[0]], trailNodes: [tentative], turn: 0 });
  assert.equal(r.id, "c1");
  assert.deepEqual(r.messages, []);
  assert.deepEqual(r.nodes, []);
  assert.equal(r.turn, 0);
  assert.equal(isEmptyTrail(r), true);
  assert.equal(isEmptyTrail(build()), false);
});

test("레코드 만들기: 메시지가 없어도 확정 노드가 있으면 비어 있지 않다", () => {
  const r = build({ messages: [messages[0]], trailNodes: [confirmed] });
  assert.equal(isEmptyTrail(r), false);
  assert.deepEqual(r.nodes, [confirmed]);
});

test("레코드 검증: 저장한 값은 그대로 복원된다", () => {
  const r = build();
  assert.deepEqual(parseTrailRecord(structuredClone(r)), r);
});

test("레코드 검증: 버전·id·시각·모양이 틀리면 null이다", () => {
  const r = build();
  assert.equal(parseTrailRecord(null), null);
  assert.equal(parseTrailRecord("x"), null);
  assert.equal(parseTrailRecord({ ...r, version: 2 }), null);
  assert.equal(parseTrailRecord({ ...r, id: "" }), null);
  assert.equal(parseTrailRecord({ ...r, id: 5 }), null);
  assert.equal(parseTrailRecord({ ...r, updatedAt: "now" }), null);
  assert.equal(parseTrailRecord({ ...r, createdAt: Number.NaN }), null);
  assert.equal(parseTrailRecord({ ...r, turn: -1 }), null);
  assert.equal(parseTrailRecord({ ...r, messages: "x" }), null);
  assert.equal(parseTrailRecord({ ...r, nodes: {} }), null);
});

test("레코드 검증: 잘못된 메시지·노드는 하나씩 버리고, 잠정 노드가 섞여 있으면 버린다", () => {
  const r = build();
  const parsed = parseTrailRecord({
    ...r,
    messages: [...r.messages, { id: 1 }, null, { id: "bot_9", role: "system", content: "x" }],
    nodes: [...r.nodes, tentative, { paperId: "", visitedAt: 1 }, { paperId: "p9" }],
  });
  assert.ok(parsed);
  assert.deepEqual(parsed.messages.map((m) => m.id), ["user_1", "bot_1"]);
  assert.deepEqual(parsed.nodes, [confirmed]);
});

test("예전 세션 변환: 확정 노드만 옮기고 시각은 세션이 가진 값에서 정한다", () => {
  const session: StoredSession = {
    version: SESSION_VERSION,
    conversationId: "old",
    turn: 3,
    messages: [{ id: "user_1", role: "user", content: "q" }],
    trailNodes: [{ paperId: "a", visitedAt: 50 }, { paperId: "b", visitedAt: 70, tentative: true }],
    savedAt: 90,
  };
  const r = trailRecordFromSession(session, 1000);
  assert.equal(r.id, "old");
  assert.equal(r.turn, 3);
  assert.deepEqual(r.nodes.map((n) => n.paperId), ["a"]);
  assert.equal(r.createdAt, 50);
  assert.equal(r.updatedAt, 90);
  assert.deepEqual(parseTrailRecord(r), r);
  // 저장 시각이 없으면 지금 시각을 쓴다.
  const noTime = trailRecordFromSession({ ...session, savedAt: 0, trailNodes: [] }, 1000);
  assert.equal(noTime.createdAt, 1000);
  assert.equal(noTime.updatedAt, 1000);
});

test("저장소: 마지막으로 갱신된 레코드가 지금 Trail이고, 같은 id로 저장하면 덮어쓴다", async () => {
  const store = new TrailStore(new MemoryTrailBackend());
  assert.equal(await store.loadActive(), null);
  assert.equal(await store.isEmpty(), true);
  await store.save(record("a", 10));
  await store.save(record("b", 20));
  assert.equal((await store.loadActive())?.id, "b");
  await store.save({ ...record("a", 30), turn: 7 });
  const active = await store.loadActive();
  assert.equal(active?.id, "a");
  assert.equal(active?.turn, 7);
  assert.deepEqual((await store.list()).map((r) => r.id), ["a", "b"]);
  assert.equal(await store.isEmpty(), false);
});

test("저장소: 새 Trail을 시작해도 이전 Trail은 이력에 남고, 새 빈 Trail이 지금 Trail이 된다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("old", 10));
  const previous = record("old", 99);
  const fresh = record("new", 100, false);
  await store.switchTo(previous, fresh);
  const active = await store.loadActive();
  assert.equal(active?.id, "new");
  assert.equal(isEmptyTrail(active!), true);
  assert.deepEqual([...backend.records.keys()].sort(), ["new", "old"]);
  assert.equal(backend.records.get("old")?.messages.length, 1);
  assert.equal(backend.records.get("old")?.updatedAt, 99);
});

test("저장소: 비어 있던 Trail에서 새 Trail을 시작하면 빈 레코드가 쌓이지 않는다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("e1", 10, false));
  await store.switchTo(record("e1", 50, false), record("e2", 51, false));
  assert.deepEqual([...backend.records.keys()], ["e2"]);
  await store.switchTo(record("e2", 60, false), record("e3", 61, false));
  assert.deepEqual([...backend.records.keys()], ["e3"]);
});

test("저장소: 새 Trail에서 질문한 뒤에는 그 Trail이 계속 지금 Trail이다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.switchTo(record("old", 99), record("new", 100, false));
  await store.save({ ...record("new", 150), turn: 2 });
  const active = await store.loadActive();
  assert.equal(active?.id, "new");
  assert.equal(active?.turn, 2);
  assert.equal(backend.records.size, 2);
});

test("저장소: 개별 레코드를 지울 수 있고, 없는 id를 지워도 오류가 없다", async () => {
  const store = new TrailStore(new MemoryTrailBackend());
  await store.save(record("a", 10));
  await store.save(record("b", 20));
  await store.remove("b");
  await store.remove("없음");
  assert.deepEqual((await store.list()).map((r) => r.id), ["a"]);
});

test("저장소: 가장 최근 레코드가 손상되면 지금 Trail은 없는 것으로 보되 비어 있다고 보지는 않는다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("good", 10));
  backend.records.set("bad", { ...record("bad", 20), version: 99 } as unknown as TrailRecord);
  assert.equal(await store.loadActive(), null);
  assert.equal(await store.isEmpty(), false);
  assert.deepEqual((await store.list()).map((r) => r.id), ["good"]);
});

test("메모리 백엔드: 저장한 뒤 원본을 바꿔도 저장된 값은 그대로다(IndexedDB처럼 복제한다)", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  const r = record("a", 10);
  await store.save(r);
  r.messages.push({ id: "x", role: "user", content: "나중에 추가" });
  assert.equal((await store.loadActive())?.messages.length, 1);
});

test("요약: 첫 질문이 제목이고, 공백은 하나로 줄이며 길면 자른다", () => {
  const r = build();
  const sum = summarizeTrail(r);
  assert.equal(sum.id, "c1");
  assert.equal(sum.title, "주제가 뭐야?");
  assert.equal(sum.paperCount, 1);
  assert.equal(sum.firstPaper, "Attention");
  assert.equal(sum.questionCount, 1);
  assert.equal(sum.updatedAt, 200);
  const long = summarizeTrail({ ...r, messages: [{ id: "user_1", role: "user", content: `  긴\n\n질문 ${"가".repeat(200)}` }] });
  assert.ok(long.title.startsWith("긴 질문 가"));
  assert.equal(long.title.length, SUMMARY_TITLE_CHARS + 1);
  assert.ok(long.title.endsWith("…"));
});

test("요약: 질문이 없으면 첫 논문 제목, 제목이 없으면 논문 ID를 쓴다", () => {
  const noQuestion = { ...record("a", 1), messages: [], nodes: [{ paperId: "p1", title: "  논문 제목  ", visitedAt: 1 }] };
  assert.equal(summarizeTrail(noQuestion).title, "논문 제목");
  const noTitle = { ...noQuestion, nodes: [{ paperId: "2401.00001", visitedAt: 1 }] };
  assert.equal(summarizeTrail(noTitle).title, "2401.00001");
  assert.equal(summarizeTrail(noTitle).firstPaper, "2401.00001");
  assert.equal(summarizeTrail(record("e", 1, false)).title, "");
});

test("이전 Trail 목록: 최근 갱신순 8개, 지금 Trail·빈 레코드·손상된 레코드는 뺀다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  for (let i = 1; i <= 12; i++) await store.save(record(`t${i}`, i * 10));
  await store.save(record("empty", 500, false));
  backend.records.set("bad", { ...record("bad", 400), version: 99 } as unknown as TrailRecord);
  await store.save(record("current", 600));
  const list = await store.listPrevious({ excludeId: "current" });
  assert.equal(list.length, 8);
  assert.deepEqual(list.map((s) => s.id), ["t12", "t11", "t10", "t9", "t8", "t7", "t6", "t5"]);
  assert.deepEqual((await store.listPrevious({ excludeId: "current", limit: 3 })).map((s) => s.id), ["t12", "t11", "t10"]);
});

test("이전 Trail 목록: 저장된 것이 적으면 있는 만큼, 없으면 빈 목록", async () => {
  const store = new TrailStore(new MemoryTrailBackend());
  assert.deepEqual(await store.listPrevious(), []);
  await store.save(record("a", 10));
  assert.deepEqual((await store.listPrevious({ excludeId: "a" })).length, 0);
  assert.deepEqual((await store.listPrevious()).map((s) => s.id), ["a"]);
});

test("불러오기: id로 한 레코드를 읽고, 없거나 손상되면 null", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("a", 10));
  backend.records.set("bad", { ...record("bad", 20), version: 99 } as unknown as TrailRecord);
  assert.equal((await store.load("a"))?.id, "a");
  assert.equal(await store.load("없음"), null);
  assert.equal(await store.load("bad"), null);
});

test("지금 Trail 바꾸기: 이전 Trail로 합치면 그 레코드가 가장 최근이 되고, 질문 없던 지금 Trail은 지워진다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("old", 10));
  await store.save(record("now", 50, false)); // 질문 없는 지금 Trail(빈 레코드)
  const loaded = (await store.load("old"))!;
  await store.switchTo(record("now", 99, false), { ...loaded, updatedAt: 100 });
  assert.equal((await store.loadActive())?.id, "old");
  assert.deepEqual([...backend.records.keys()], ["old"]);
});

test("지금 Trail 바꾸기: 같은 id로 바꾸면 그대로 저장만 한다(지우지 않는다)", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.switchTo(record("a", 10, false), record("a", 20));
  assert.deepEqual([...backend.records.keys()], ["a"]);
  assert.equal(backend.records.get("a")?.updatedAt, 20);
});

test("지금 Trail 바꾸기: 질문이 있던 지금 Trail은 이전 Trail로 옮겨도 이력에 남는다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("old", 10));
  await store.save(record("now", 50)); // 질문 있는 지금 Trail
  const loaded = (await store.load("old"))!;
  await store.switchTo(record("now", 99), { ...loaded, updatedAt: 100 });
  assert.equal((await store.loadActive())?.id, "old");
  assert.deepEqual([...backend.records.keys()].sort(), ["now", "old"]);
  assert.equal(backend.records.get("now")?.updatedAt, 99);
});

test("기록 삭제: since 이후에 갱신된 Trail만 세고 지운다(경계는 포함)", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("old", 100));
  await store.save(record("edge", 200));
  await store.save(record("new", 300));
  assert.equal(await store.countSince(200), 2);
  assert.equal(await store.deleteSince(200), 2);
  assert.deepEqual([...backend.records.keys()], ["old"]);
  assert.equal(await store.countSince(200), 0);
});

test("기록 삭제: 빈 레코드와 손상된 레코드는 세지 않지만 지운다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("full", 300));
  await store.save(record("marker", 310, false));
  backend.records.set("bad", { ...record("bad", 320), version: 99 } as unknown as TrailRecord);
  assert.equal(await store.countSince(0), 1);
  assert.equal(await store.deleteSince(0), 3);
  assert.equal(backend.records.size, 0);
});

test("기록 삭제 뒤: 삭제 범위 밖의 더 오래된 Trail이 지금 Trail이 된다", async () => {
  const backend = new MemoryTrailBackend();
  const store = new TrailStore(backend);
  await store.save(record("old", 100));
  await store.save(record("recent", 900));
  await store.deleteSince(500);
  assert.equal((await store.loadActive())?.id, "old");
});
