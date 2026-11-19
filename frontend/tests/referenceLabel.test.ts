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
