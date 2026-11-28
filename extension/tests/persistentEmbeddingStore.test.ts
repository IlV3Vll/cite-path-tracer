import { test } from "node:test";
import assert from "node:assert/strict";
import { DenseRetriever, type Embedder } from "../src/lib/retrieval/dense.ts";
import {
  MemoryEmbeddingBackend,
  PersistentEmbeddingStore,
  type EmbeddingBackend,
} from "../src/lib/retrieval/persistentEmbeddingStore.ts";
import type { TrailChunk } from "../src/lib/store/globalPaperCache.ts";

function chunk(id: string, text: string, paperId = "p1"): TrailChunk {
  return { paperId, paperTitle: "T", chunkId: id, section: "S", sectionId: "S1", paragraphIndex: 0, text, referenceIds: [] };
}

function countingEmbedder(calls: string[][], modelId = "fake|q8"): Embedder {
  return {
    modelId,
    async embed(texts) {
      calls.push(texts);
      return texts.map((t) => [t.length, t.charCodeAt(t.length - 1) / 100, 1]);
    },
  };
}

const store = (backend: EmbeddingBackend, salt = "rev1|v1|b1") => new PersistentEmbeddingStore({ backend, salt, onError: () => {} });

test("영속 저장소: 새 인스턴스(사이드패널을 다시 연 경우)에서 저장된 벡터를 읽는다", async () => {
  const backend = new MemoryEmbeddingBackend();
  await store(backend).putMany("ns", [["p1#a@00000001", [0.5, 1.25, -2]]]);
  const fresh = store(backend);
  const got = await fresh.getMany("ns", ["p1#a@00000001", "p1#b@00000002"]);
  assert.deepEqual(got.get("p1#a@00000001"), [0.5, 1.25, -2]);
  assert.equal(got.has("p1#b@00000002"), false);
  const [record] = [...backend.records.values()];
  assert.equal(record.paperId, "p1");
  assert.equal(record.dim, 3);
});

test("영속 저장소: namespace나 salt(모델 리비전·형식·batch)가 다르면 저장된 벡터를 쓰지 않는다", async () => {
  const backend = new MemoryEmbeddingBackend();
  await store(backend).putMany("ns", [["k", [1, 2]]]);
  assert.equal((await store(backend, "rev2|v1|b1").getMany("ns", ["k"])).size, 0);
  assert.equal((await store(backend, "rev1|v1|b8").getMany("ns", ["k"])).size, 0);
  assert.equal((await store(backend).getMany("other-model", ["k"])).size, 0);
  assert.equal((await store(backend).getMany("ns", ["k"])).size, 1);
});

test("영속 저장소: 손상된 레코드(차원 불일치, NaN)는 없는 것으로 본다", async () => {
  const backend = new MemoryEmbeddingBackend();
  const s = store(backend);
  await s.putMany("ns", [["good", [1, 2]], ["dim", [1, 2]], ["nan", [1, 2]]]);
  const id = (k: string) => `${s.fullNamespace("ns")}\u0000${k}`;
  backend.records.get(id("dim"))!.dim = 5;
  backend.records.get(id("nan"))!.vector[0] = Number.NaN;
  const got = await store(backend).getMany("ns", ["good", "dim", "nan"]);
  assert.deepEqual([...got.keys()], ["good"]);
});

test("영속 저장소: 백엔드가 읽기·쓰기에 실패해도 오류를 던지지 않고 메모리에서 계속 쓴다", async () => {
  const errors: string[] = [];
  const broken: EmbeddingBackend = {
    async get() { throw new Error("idb down"); },
    async put() { throw new Error("quota"); },
    async deleteOtherNamespaces() { throw new Error("idb down"); },
  };
  const s = new PersistentEmbeddingStore({ backend: broken, salt: "x", onError: (where) => errors.push(where) });
  assert.equal((await s.getMany("ns", ["k"])).size, 0);
  await s.putMany("ns", [["k", [1, 2]]]);
  assert.deepEqual((await s.getMany("ns", ["k"])).get("k"), [1, 2]); // 메모리에 남아 있다
  assert.equal(await s.pruneStale("ns"), 0);
  assert.deepEqual(errors, ["읽기", "쓰기", "오래된 레코드 정리"]);
});

test("영속 저장소: pruneStale은 현재 namespace가 아닌 레코드만 지운다", async () => {
  const backend = new MemoryEmbeddingBackend();
  await store(backend, "rev1|v1|b1").putMany("ns", [["old", [1]]]);
  const current = store(backend, "rev2|v1|b1");
  await current.putMany("ns", [["new", [2]]]);
  assert.equal(await current.pruneStale("ns"), 1);
  assert.equal(backend.records.size, 1);
  assert.equal((await current.getMany("ns", ["new"])).size, 1);
});

test("Dense + 영속 저장소: 두 번째 세션은 같은 chunk를 다시 임베딩하지 않고 같은 순위를 낸다", async () => {
  const backend = new MemoryEmbeddingBackend();
  const chunks = [chunk("a", "aaa"), chunk("b", "bb"), chunk("c", "c")];
  const calls1: string[][] = [];
  const first = new DenseRetriever({ embedder: countingEmbedder(calls1), store: store(backend), batchSize: 1, documentPrefix: "passage: " });
  assert.equal(await first.prepare(chunks), 3);
  const r1 = await first.retrieve({ text: "q", topK: 3 }, chunks);

  const calls2: string[][] = [];
  const second = new DenseRetriever({ embedder: countingEmbedder(calls2), store: store(backend), batchSize: 1, documentPrefix: "passage: " });
  assert.equal(await second.prepare(chunks), 0);
  const r2 = await second.retrieve({ text: "q", topK: 3 }, chunks);
  assert.deepEqual(calls2, [["q"]]); // 질의만 계산했다
  assert.deepEqual(r2.contexts.map((c) => c.chunkId), r1.contexts.map((c) => c.chunkId));
});

test("Dense + 영속 저장소: 본문이 바뀐 chunk와 새 chunk만 다시 계산한다", async () => {
  const backend = new MemoryEmbeddingBackend();
  const warm = new DenseRetriever({ embedder: countingEmbedder([]), store: store(backend), batchSize: 1 });
  await warm.prepare([chunk("a", "aaa"), chunk("b", "bb")]);

  const calls: string[][] = [];
  const next = new DenseRetriever({ embedder: countingEmbedder(calls), store: store(backend), batchSize: 1 });
  await next.prepare([chunk("a", "aaa"), chunk("b", "bb edited"), chunk("c", "ccc")]);
  assert.deepEqual(calls.flat().sort(), ["bb edited", "ccc"]);
});

test("Dense + 영속 저장소: 모델이 바뀌면(modelId) 저장된 벡터를 쓰지 않는다", async () => {
  const backend = new MemoryEmbeddingBackend();
  const chunks = [chunk("a", "aaa")];
  await new DenseRetriever({ embedder: countingEmbedder([], "m1|q8"), store: store(backend), batchSize: 1 }).prepare(chunks);
  const calls: string[][] = [];
  await new DenseRetriever({ embedder: countingEmbedder(calls, "m2|q8"), store: store(backend), batchSize: 1 }).prepare(chunks);
  assert.equal(calls.length, 1);
});
