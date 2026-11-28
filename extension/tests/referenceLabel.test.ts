import { test } from "node:test";
import assert from "node:assert/strict";
import { printedReferenceNumber } from "../src/lib/hopper/references/referenceLabel.ts";

test("printedReferenceNumber: 대괄호·마침표 표기에서 번호를 읽는다", () => {
  assert.equal(printedReferenceNumber("[23]"), "23");
  assert.equal(printedReferenceNumber(" [ 3 ] "), "3");
  assert.equal(printedReferenceNumber("3."), "3");
  assert.equal(printedReferenceNumber("12"), "12");
});

test("printedReferenceNumber: 번호 방식이 아니면 null이다", () => {
  assert.equal(printedReferenceNumber("Vaswani et al. (2017)"), null);
  assert.equal(printedReferenceNumber("[Bahdanau14]"), null);
  assert.equal(printedReferenceNumber("[1, 2]"), null);
  assert.equal(printedReferenceNumber(""), null);
  assert.equal(printedReferenceNumber(null), null);
  assert.equal(printedReferenceNumber(undefined), null);
});

import { sortByPrintedNumber } from "../src/lib/hopper/references/referenceLabel.ts";

const e = (key: string, label: string | null): [string, { label: string | null }] => [key, { label }];

test("sortByPrintedNumber: 숫자 번호가 모두 있으면 번호 순으로, 같은 번호는 원래 순서를 유지한다", () => {
  const input = [e("bib23", "[23]"), e("bib3", "[3]"), e("bibA", "[3]"), e("bib10", "[10]")];
  assert.deepEqual(sortByPrintedNumber(input).map(([k]) => k), ["bib3", "bibA", "bib10", "bib23"]);
  // 입력은 바뀌지 않는다.
  assert.deepEqual(input.map(([k]) => k), ["bib23", "bib3", "bibA", "bib10"]);
});

test("sortByPrintedNumber: 번호가 없는 항목이 하나라도 있으면 원래 순서를 그대로 둔다", () => {
  const input = [e("b", "Vaswani 2017"), e("a", "[1]")];
  assert.deepEqual(sortByPrintedNumber(input).map(([k]) => k), ["b", "a"]);
  assert.deepEqual(sortByPrintedNumber([]), []);
});
