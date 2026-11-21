import { test } from "node:test";
import assert from "node:assert/strict";
import { passageText } from "./qasper_eval_common.mjs";

test("접두를 끄면 기존과 같은 입력이다", () => {
  assert.equal(passageText({ section: "Method", text: "본문" }), "passage: 본문");
  assert.equal(passageText({ section: "Method", text: "본문" }, false), "passage: 본문");
});

test("접두를 켜면 섹션 제목이 본문 앞에 줄바꿈으로 붙는다", () => {
  assert.equal(passageText({ section: "Introduction", text: "본문" }, true), "passage: Introduction\n본문");
});

test("Qasper의 계층 구분자(:::)를 > 로 바꾼다", () => {
  assert.equal(passageText({ section: "Method ::: Training Loss", text: "t" }, true), "passage: Method > Training Loss\nt");
});

test("제목이 없으면 붙이지 않는다", () => {
  assert.equal(passageText({ section: "", text: "t" }, true), "passage: t");
  assert.equal(passageText({ text: "t" }, true), "passage: t");
  assert.equal(passageText({ section: null, text: "t" }, true), "passage: t");
});
