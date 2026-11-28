import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_HISTORY_RANGE, HISTORY_RANGES, historyRangeStart } from "../src/lib/chat/historyRange.ts";

const NOW = 10 * 24 * 60 * 60 * 1000;

test("기간 목록: 전체, 지난 1시간, 지난 24시간, 지난 7일 순서이고 기본은 지난 1시간", () => {
  assert.deepEqual(HISTORY_RANGES.map((r) => r.label), ["전체", "지난 1시간", "지난 24시간", "지난 7일"]);
  assert.equal(DEFAULT_HISTORY_RANGE, "hour");
  assert.ok(HISTORY_RANGES.some((r) => r.id === DEFAULT_HISTORY_RANGE));
});

test("기간 시작 시각: 전체는 0, 나머지는 지금에서 그 길이만큼 이전", () => {
  assert.equal(historyRangeStart("all", NOW), 0);
  assert.equal(historyRangeStart("hour", NOW), NOW - 3_600_000);
  assert.equal(historyRangeStart("day", NOW), NOW - 24 * 3_600_000);
  assert.equal(historyRangeStart("week", NOW), NOW - 7 * 24 * 3_600_000);
});

test("기간 시작 시각: 시계가 아주 이르면 음수가 되지 않는다", () => {
  assert.equal(historyRangeStart("week", 1000), 0);
});
