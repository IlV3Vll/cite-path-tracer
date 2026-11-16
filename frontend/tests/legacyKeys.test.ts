import { test } from "node:test";
import assert from "node:assert/strict";
import { isLegacyTrailStorageKey, isLegacyVersionedPaperKey } from "../src/lib/store/legacyKeys.ts";

test("버전 접미사가 붙은 arXiv 키만 고아로 본다", () => {
  assert.equal(isLegacyVersionedPaperKey("2401.12345v2"), true);
  assert.equal(isLegacyVersionedPaperKey("0704.0001v10"), true);
  assert.equal(isLegacyVersionedPaperKey("2401.12345"), false);
  assert.equal(isLegacyVersionedPaperKey("10.1000/xyz123"), false);
  assert.equal(isLegacyVersionedPaperKey("openalex:W123v2"), false);
});

test("trail_ 접두사 키만 정리 대상이다", () => {
  assert.equal(isLegacyTrailStorageKey("trail_store"), true);
  assert.equal(isLegacyTrailStorageKey("trail_123"), true);
  assert.equal(isLegacyTrailStorageKey("citeTrailSession"), false);
  assert.equal(isLegacyTrailStorageKey("legacyCacheCleanupV1"), false);
});
