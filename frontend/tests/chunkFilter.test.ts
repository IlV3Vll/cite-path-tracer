import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIN_SEARCHABLE_CHUNK_CHARS,
  filterSearchableChunks,
  searchableLength,
} from "../src/lib/retrieval/chunkFilter.ts";

const c = (chunkId: string, text: string) => ({ chunkId, text });

test("제목형 짧은 chunk는 검색 대상에서 빠지고 본문 chunk는 남는다", () => {
  const body = "The Transformer allows for significantly more parallelization and can reach a new state of the art.";
  const kept = filterSearchableChunks([
    c("s3_p1", "Multi-Head Attention"),
    c("s3_p2", "Scaled Dot-Product Attention"),
    c("s3_p3", body),
  ]);
  assert.deepEqual(kept.map((x) => x.chunkId), ["s3_p3"]);
});

test("길이는 공백을 하나로 줄이고 앞뒤를 자른 뒤 센다", () => {
  assert.equal(searchableLength("  a \n\n b\t c  "), 5);
  const padded = "x".repeat(MIN_SEARCHABLE_CHUNK_CHARS - 1) + "\n\n\n\n";
  assert.equal(filterSearchableChunks([c("a", padded)]).length, 0);
  assert.equal(filterSearchableChunks([c("a", "x".repeat(MIN_SEARCHABLE_CHUNK_CHARS))]).length, 1);
});

test("입력을 바꾸지 않고, 기준값을 지정할 수 있다", () => {
  const input = [c("a", "short"), c("b", "a bit longer text")];
  const out = filterSearchableChunks(input, 10);
  assert.deepEqual(out.map((x) => x.chunkId), ["b"]);
  assert.equal(input.length, 2);
});
