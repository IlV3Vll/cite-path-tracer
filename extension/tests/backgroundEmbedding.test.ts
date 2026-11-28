import { test } from "node:test";
import assert from "node:assert/strict";
import { DenseRetriever, InMemoryEmbeddingStore, type Embedder } from "../src/lib/retrieval/index.ts";
import { WorkerEmbedder, type WorkerLike } from "../src/lib/retrieval/workerEmbedder.ts";
import type { EmbedWorkerRequest, EmbedWorkerResponse } from "../src/lib/retrieval/embedProtocol.ts";
import type { TrailChunk } from "../src/lib/store/globalPaperCache.ts";

function chunk(id: string, text: string): TrailChunk {
  return { paperId: "p", paperTitle: "T", chunkId: id, section: "S", sectionId: "S1", paragraphIndex: 0, text, referenceIds: [] };
}

/** 글자 수와 첫 글자로 만든 3차원 벡터. 비동기 지연을 흉내 낸다. */
function delayedEmbedder(calls: string[][]): Embedder {
  return {
    modelId: "fake",
    async embed(texts) {
      calls.push(texts);
      await new Promise((r) => setTimeout(r, 5));
      return texts.map((t) => [t.length, t.charCodeAt(t.length - 1), 1]);
    },
  };
}

test("Dense.prepare: 미리 계산하면 retrieve가 chunk를 다시 임베딩하지 않는다", async () => {
  const calls: string[][] = [];
  const dense = new DenseRetriever({ embedder: delayedEmbedder(calls), batchSize: 2 });
  const chunks = [chunk("a", "aaa"), chunk("b", "bb"), chunk("c", "c")];
  assert.equal(await dense.prepare(chunks), 3);
  assert.equal(calls.length, 2); // 2 + 1
  const before = calls.length;
  await dense.retrieve({ text: "q" }, chunks);
  assert.equal(calls.length, before + 1); // 질의만
  assert.equal(await dense.prepare(chunks), 0);
});

test("Dense: prepare와 retrieve가 동시에 와도 같은 chunk를 한 번만 계산한다", async () => {
  const calls: string[][] = [];
  const dense = new DenseRetriever({ embedder: delayedEmbedder(calls), batchSize: 2 });
  const chunks = [chunk("a", "aaa"), chunk("b", "bb"), chunk("c", "c"), chunk("d", "dddd")];
  const prep = dense.prepare(chunks);
  const res = await dense.retrieve({ text: "q", topK: 4 }, chunks);
  await prep;
  const embeddedDocs = calls.flat().filter((t) => t !== "q");
  assert.deepEqual(embeddedDocs.sort(), ["aaa", "bb", "c", "dddd"]);
  assert.equal(res.contexts.length, 4);
});

test("Dense: 임베딩이 실패하면 기다리던 호출도 실패하고, 다음 호출은 다시 시도한다", async () => {
  let fail = true;
  const embedder: Embedder = {
    modelId: "flaky",
    async embed(texts) {
      await new Promise((r) => setTimeout(r, 2));
      if (fail) throw new Error("boom");
      return texts.map(() => [1, 0]);
    },
  };
  const dense = new DenseRetriever({ embedder, batchSize: 1 });
  const chunks = [chunk("a", "aaa"), chunk("b", "bb")];
  const prep = dense.prepare(chunks);
  const retr = dense.retrieve({ text: "q" }, chunks);
  await assert.rejects(prep, /boom/);
  await assert.rejects(retr, /boom/);
  fail = false;
  assert.equal(await dense.prepare(chunks), 2);
});

/** WorkerLike 가짜. 메시지를 받으면 handler가 응답한다. */
function fakeWorker(handler: (m: EmbedWorkerRequest) => EmbedWorkerResponse | null) {
  const listeners: { message: Array<(e: { data: EmbedWorkerResponse }) => void>; error: Array<(e: { message?: string }) => void> } = { message: [], error: [] };
  const log: EmbedWorkerRequest[] = [];
  let terminated = false;
  const worker: WorkerLike = {
    postMessage(m) {
      log.push(m);
      queueMicrotask(() => {
        const r = handler(m);
        if (r) listeners.message.forEach((l) => l({ data: r }));
      });
    },
    terminate() { terminated = true; },
    addEventListener(type: "message" | "error", l: never) {
      (listeners[type] as unknown[]).push(l);
    },
  } as WorkerLike;
  return { worker, log, emit: (message?: string) => listeners.error.forEach((l) => l({ message })), get terminated() { return terminated; } };
}

const options = { model: "m", dtype: "q8" as const };

test("WorkerEmbedder: init 뒤 embed 요청을 Worker로 보내고 벡터를 돌려준다", async () => {
  const fw = fakeWorker((m) => (m.type === "init" ? { id: m.id, ok: true } : { id: m.id, ok: true, vectors: m.texts.map((t) => [t.length]) }));
  const emb = new WorkerEmbedder({ options, createWorker: () => fw.worker, createFallback: async () => { throw new Error("쓰이면 안 된다"); } });
  assert.equal(emb.modelId, "m|q8");
  assert.deepEqual(await emb.embed(["ab", "c"]), [[2], [1]]);
  assert.deepEqual(await emb.embed(["xyz"]), [[3]]);
  assert.deepEqual(fw.log.map((m) => m.type), ["init", "embed", "embed"]); // init은 한 번
  assert.equal(emb.mode, "worker");
});

test("WorkerEmbedder: 동시 요청의 응답이 섞이지 않는다", async () => {
  const fw = fakeWorker((m) => (m.type === "init" ? { id: m.id, ok: true } : { id: m.id, ok: true, vectors: m.texts.map((t) => [t.length]) }));
  const emb = new WorkerEmbedder({ options, createWorker: () => fw.worker, createFallback: async () => { throw new Error("x"); } });
  const [a, b] = await Promise.all([emb.embed(["a"]), emb.embed(["bbb", "cc"])]);
  assert.deepEqual(a, [[1]]);
  assert.deepEqual(b, [[3], [2]]);
});

test("WorkerEmbedder: Worker 초기화 실패 시 대체 임베더를 쓰고 Worker를 다시 만들지 않는다", async () => {
  let created = 0;
  const fw = fakeWorker((m) => ({ id: m.id, ok: false, error: "모델 로드 실패" }));
  const emb = new WorkerEmbedder({
    options,
    createWorker: () => { created++; return fw.worker; },
    createFallback: async () => ({ modelId: "m|q8", embed: async (t: string[]) => t.map(() => [9]) }),
  });
  const origWarn = console.warn; console.warn = () => {};
  try {
    assert.deepEqual(await emb.embed(["a"]), [[9]]);
    assert.deepEqual(await emb.embed(["b"]), [[9]]);
  } finally { console.warn = origWarn; }
  assert.equal(created, 1);
  assert.equal(fw.terminated, true);
  assert.equal(emb.mode, "fallback");
});

test("WorkerEmbedder: Worker 생성이 예외를 던져도 대체 임베더로 동작한다", async () => {
  const emb = new WorkerEmbedder({
    options,
    createWorker: () => { throw new Error("CSP"); },
    createFallback: async () => ({ modelId: "m|q8", embed: async (t: string[]) => t.map(() => [7]) }),
  });
  const origWarn = console.warn; console.warn = () => {};
  try { assert.deepEqual(await emb.embed(["a"]), [[7]]); } finally { console.warn = origWarn; }
});

test("WorkerEmbedder: 추론 오류는 대체하지 않고 그대로 던진다", async () => {
  const fw = fakeWorker((m) => (m.type === "init" ? { id: m.id, ok: true } : { id: m.id, ok: false, error: "추론 실패" }));
  const emb = new WorkerEmbedder({ options, createWorker: () => fw.worker, createFallback: async () => { throw new Error("쓰이면 안 된다"); } });
  await assert.rejects(emb.embed(["a"]), /추론 실패/);
});

test("WorkerEmbedder: 준비 후 Worker가 죽으면 대기 중 요청이 실패하고 다음 요청에서 새로 시작한다", async () => {
  let created = 0;
  const workers: Array<ReturnType<typeof fakeWorker>> = [];
  const make = () => {
    created++;
    const idx = created;
    const fw = fakeWorker((m) => {
      if (m.type === "init") return { id: m.id, ok: true };
      return idx === 1 ? null : { id: m.id, ok: true, vectors: m.texts.map(() => [idx]) }; // 첫 Worker는 embed에 응답하지 않는다
    });
    workers.push(fw);
    return fw.worker;
  };
  const emb = new WorkerEmbedder({ options, createWorker: make, createFallback: async () => { throw new Error("x"); } });
  const first = emb.embed(["a"]);
  await new Promise((r) => setTimeout(r, 5));
  workers[0].emit("메모리 부족");
  await assert.rejects(first, /메모리 부족/);
  assert.deepEqual(await emb.embed(["b"]), [[2]]);
  assert.equal(created, 2);
});
