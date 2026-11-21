import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptiveK, fixedK, relativeThreshold } from "./adaptive_k.mjs";

test("가장 큰 낙폭 지점에서 자르고 여유분을 더한다", () => {
  const s = [0.9, 0.88, 0.87, 0.6, 0.59, 0.58, 0.57, 0.56, 0.55, 0.54];
  assert.equal(adaptiveK(s, { buffer: 0 }), 3); // 0.87 → 0.6 이 최대 낙폭
  assert.equal(adaptiveK(s, { buffer: 2 }), 5);
});

test("후보 수를 넘지 않는다", () => {
  const s = [0.9, 0.5, 0.49];
  assert.equal(adaptiveK(s, { buffer: 5 }), 3);
});

test("간격 탐색은 상위 90% 구간으로 제한된다", () => {
  // 꼴찌 쪽에서 가장 큰 낙폭이 나도 무시한다
  const s = [0.9, 0.89, 0.88, 0.87, 0.86, 0.85, 0.84, 0.83, 0.82, 0.1];
  assert.equal(adaptiveK(s, { buffer: 0 }), 1); // 상위 9개 안에서는 모든 낙폭이 0.01로 같고 첫 번째가 선택됨
});

test("후보가 0~1개일 때", () => {
  assert.equal(adaptiveK([], { buffer: 5 }), 0);
  assert.equal(adaptiveK([0.5], { buffer: 5 }), 1);
});

test("고정 k와 상대 임계", () => {
  const s = [0.9, 0.89, 0.8, 0.7];
  assert.equal(fixedK(5)(s), 4);
  assert.equal(fixedK(2)(s), 2);
  assert.equal(relativeThreshold(0.02)(s), 2);
  assert.equal(relativeThreshold(0)(s), 1);
});
