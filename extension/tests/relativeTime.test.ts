import { test } from "node:test";
import assert from "node:assert/strict";
import { formatRelativeTime } from "../src/lib/chat/relativeTime.ts";

const NOW = new Date(2026, 10, 26, 12, 0, 0).getTime(); // 2026-11-26 12:00 (실행 환경 시간대)
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test("상대 시간: 1분 안이거나 미래면 방금", () => {
  assert.equal(formatRelativeTime(NOW, NOW), "방금");
  assert.equal(formatRelativeTime(NOW - 59_000, NOW), "방금");
  assert.equal(formatRelativeTime(NOW + 5 * MIN, NOW), "방금");
});

test("상대 시간: 분·시간·어제·일 단위", () => {
  assert.equal(formatRelativeTime(NOW - MIN, NOW), "1분 전");
  assert.equal(formatRelativeTime(NOW - 59 * MIN, NOW), "59분 전");
  assert.equal(formatRelativeTime(NOW - HOUR, NOW), "1시간 전");
  assert.equal(formatRelativeTime(NOW - 23 * HOUR, NOW), "23시간 전");
  assert.equal(formatRelativeTime(NOW - DAY, NOW), "어제");
  assert.equal(formatRelativeTime(NOW - 47 * HOUR, NOW), "어제");
  assert.equal(formatRelativeTime(NOW - 2 * DAY, NOW), "2일 전");
  assert.equal(formatRelativeTime(NOW - 6 * DAY - 23 * HOUR, NOW), "6일 전");
});

test("상대 시간: 7일이 넘으면 날짜, 해가 다르면 연도도 쓴다", () => {
  const d = (y: number, m: number, day: number) => new Date(y, m - 1, day, 9, 0, 0).getTime();
  assert.equal(formatRelativeTime(d(2026, 11, 3), NOW), "11월 3일");
  assert.equal(formatRelativeTime(d(2025, 12, 31), NOW), "2025년 12월 31일");
});

test("상대 시간: 숫자가 아니면 빈 문자열", () => {
  assert.equal(formatRelativeTime(Number.NaN, NOW), "");
  assert.equal(formatRelativeTime(NOW, Number.NaN), "");
});
