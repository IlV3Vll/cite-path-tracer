import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalArxivId } from "../src/lib/ids/arxivId.ts";

test("버전 접미사를 제거한다", () => {
  assert.equal(canonicalArxivId("2401.12345v2"), "2401.12345");
  assert.equal(canonicalArxivId("2401.12345v10"), "2401.12345");
  assert.equal(canonicalArxivId("0704.0001v3"), "0704.0001");
});

test("버전이 없으면 그대로 둔다", () => {
  assert.equal(canonicalArxivId("2401.12345"), "2401.12345");
});

test("arXiv: 접두사, 공백, 끝 슬래시를 정리한다", () => {
  assert.equal(canonicalArxivId("arXiv:2401.12345v1"), "2401.12345");
  assert.equal(canonicalArxivId("  2401.12345v2/ "), "2401.12345");
});

test("같은 논문의 서로 다른 버전은 같은 paperId가 된다 (KI-3)", () => {
  assert.equal(canonicalArxivId("2401.12345v1"), canonicalArxivId("2401.12345v2"));
  assert.equal(canonicalArxivId("2401.12345v2"), canonicalArxivId("2401.12345"));
});

test("지원하지 않는 형식(구형 ID 등)은 가공하지 않는다", () => {
  assert.equal(canonicalArxivId("hep-th/9901001v1"), "hep-th/9901001v1");
  assert.equal(canonicalArxivId("not-an-id"), "not-an-id");
});
