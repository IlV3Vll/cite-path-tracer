import { test } from "node:test";
import assert from "node:assert/strict";
import { PAPER_CACHE_TTL_MS, isExpiredPaper, lastVisitOf } from "../src/lib/store/paperExpiry.ts";
import { buildCachedPaper } from "../src/lib/store/paperModel.ts";

const DAY = 24 * 60 * 60 * 1000;
const now = 1_000 * DAY;

test("TTL: 마지막 방문이 TTL보다 오래됐으면 만료, 정확히 TTL이거나 더 최근이면 만료가 아니다", () => {
  assert.equal(isExpiredPaper({ paperId: "a", lastVisitedAt: now - PAPER_CACHE_TTL_MS - 1 }, now, PAPER_CACHE_TTL_MS), true);
  assert.equal(isExpiredPaper({ paperId: "a", lastVisitedAt: now - PAPER_CACHE_TTL_MS }, now, PAPER_CACHE_TTL_MS), false);
  assert.equal(isExpiredPaper({ paperId: "a", lastVisitedAt: now - DAY }, now, PAPER_CACHE_TTL_MS), false);
});

test("TTL: lastVisitedAt이 없는 기존 레코드는 parsedAt을 쓰고, 둘 다 없으면 지우지 않는다", () => {
  assert.equal(lastVisitOf({ paperId: "a", parsedAt: 5 }), 5);
  assert.equal(lastVisitOf({ paperId: "a", lastVisitedAt: 9, parsedAt: 5 }), 9);
  assert.equal(isExpiredPaper({ paperId: "a", parsedAt: now - 60 * DAY }, now, PAPER_CACHE_TTL_MS), true);
  assert.equal(isExpiredPaper({ paperId: "a" }, now, PAPER_CACHE_TTL_MS), false);
  assert.equal(isExpiredPaper({ paperId: "a", lastVisitedAt: Number.NaN }, now, PAPER_CACHE_TTL_MS), false);
});

test("TTL: 보호 대상(지금 Trail의 논문)은 오래돼도 만료되지 않는다", () => {
  const old = { paperId: "keep", lastVisitedAt: 0 };
  assert.equal(isExpiredPaper(old, now, PAPER_CACHE_TTL_MS, new Set(["keep"])), false);
  assert.equal(isExpiredPaper(old, now, PAPER_CACHE_TTL_MS, new Set(["other"])), true);
});

test("buildCachedPaper: 방문 시각(lastVisitedAt)을 기록한다", () => {
  const paper = buildCachedPaper({ paperId: "p", title: "T", sourceUrl: "https://arxiv.org/html/1706.03762", now: 1234 });
  assert.equal(paper.lastVisitedAt, 1234);
  assert.equal(paper.parsedAt, 1234);
});
