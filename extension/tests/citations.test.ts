import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceNumber, parseChunkId, resolveEvidence, splitCitations } from "../src/lib/chat/citations.ts";

const cites = (text: string) =>
  splitCitations(text)
    .filter((s) => s.kind === "cite")
    .map((s) => (s.kind === "cite" ? s.evidenceId : ""));

test("[근거 T1E1] 형태를 근거 표시로 분리한다", () => {
  assert.deepEqual(splitCitations("제안합니다. [근거 T1E1] [근거 T1E3]"), [
    { kind: "text", text: "제안합니다. " },
    { kind: "cite", evidenceId: "T1E1" },
    { kind: "text", text: " " },
    { kind: "cite", evidenceId: "T1E3" },
  ]);
});

test("모델이 쓸 수 있는 변형: 근거 접두 없음, 쉼표 그룹, 공백 차이", () => {
  assert.deepEqual(cites("가 [T2E4] 나"), ["T2E4"]);
  assert.deepEqual(cites("[근거 T1E1, T1E3]"), ["T1E1", "T1E3"]);
  assert.deepEqual(cites("[근거 T1E1, 근거 T1E3]"), ["T1E1", "T1E3"]);
  assert.deepEqual(cites("[ 근거  T12E10 ]"), ["T12E10"]);
});

test("근거 표시가 아닌 대괄호와 비슷한 문자열은 그대로 둔다", () => {
  const text = "참고문헌 [3]과 [참고], [근거], [T1], [E3], T1E3 단독은 표시가 아니다";
  assert.deepEqual(splitCitations(text), [{ kind: "text", text }]);
});

test("텍스트 부분을 이어 붙이면 표시를 뺀 원문과 같다", () => {
  const text = "A [근거 T1E1]B\n둘째 줄 [근거 T1E2, T1E3]";
  const rebuilt = splitCitations(text)
    .map((s) => (s.kind === "text" ? s.text : ""))
    .join("");
  assert.equal(rebuilt, "A B\n둘째 줄 ");
});

test("빈 문자열과 끝이 표시인 문자열", () => {
  assert.deepEqual(splitCitations(""), []);
  assert.deepEqual(splitCitations("[근거 T1E1]"), [{ kind: "cite", evidenceId: "T1E1" }]);
});

test("화면 번호는 E 뒤의 숫자다", () => {
  assert.equal(evidenceNumber("T1E3"), "3");
  assert.equal(evidenceNumber("T12E10"), "10");
  assert.equal(evidenceNumber("이상한값"), "이상한값");
});

test("chunkId를 섹션 id와 순번으로 푼다", () => {
  assert.deepEqual(parseChunkId("S3.SS2.SSS1_p0"), { sectionId: "S3.SS2.SSS1", index: 0 });
  assert.deepEqual(parseChunkId("S5.SS1_p12"), { sectionId: "S5.SS1", index: 12 });
  // 섹션 id에 `_p`가 들어 있어도 마지막 `_p`만 순번으로 본다.
  assert.deepEqual(parseChunkId("A_p1_p3"), { sectionId: "A_p1", index: 3 });
});

test("id 없는 섹션의 임시 id(sec-N)는 DOM에서 찾을 수 없으므로 null", () => {
  assert.deepEqual(parseChunkId("sec-2_p4"), { sectionId: null, index: 4 });
});

test("모양이 다른 chunkId는 null", () => {
  assert.equal(parseChunkId("nopara"), null);
  assert.equal(parseChunkId("S1_pX"), null);
  assert.equal(parseChunkId("_p1"), null);
});

const item = (evidenceId: string, tag = "") => ({ evidenceId, tag });

test("근거 찾기: 같은 메시지의 근거를 먼저 본다", () => {
  const messages = [
    { id: "b1", evidenceSent: true, evidence: [item("T1E1", "첫 답변")] },
    { id: "b2", evidenceSent: true, evidence: [item("T1E1", "다른 메시지")] },
  ];
  assert.equal(resolveEvidence("T1E1", "b1", messages)?.item.tag, "첫 답변");
  assert.equal(resolveEvidence("T1E1", "b2", messages)?.messageId, "b2");
});

test("근거 찾기: 다른 메시지의 근거로 이어진다(이전 답변을 옮겨 적은 표시)", () => {
  const messages = [
    { id: "b1", evidenceSent: true, evidence: [item("T1E2", "원래 근거")] },
    { id: "b2", evidenceSent: undefined, evidence: undefined },
  ];
  assert.deepEqual(resolveEvidence("T1E2", "b2", messages), { messageId: "b1", item: item("T1E2", "원래 근거") });
});

test("근거 찾기: 전송되지 않은 근거와 ID가 겹치면 전송된 것을 쓰고, 둘 다 전송되었으면 나중 것", () => {
  const failedFirst = [
    { id: "b1", evidenceSent: false, evidence: [item("T1E1", "전송 안 됨")] },
    { id: "b2", evidenceSent: true, evidence: [item("T1E1", "전송됨")] },
    { id: "b3", evidenceSent: undefined },
  ];
  assert.equal(resolveEvidence("T1E1", "b3", failedFirst)?.item.tag, "전송됨");
  const sentThenFailed = [
    { id: "b1", evidenceSent: true, evidence: [item("T1E1", "전송됨")] },
    { id: "b2", evidenceSent: false, evidence: [item("T1E1", "전송 안 됨")] },
    { id: "b3", evidenceSent: undefined },
  ];
  assert.equal(resolveEvidence("T1E1", "b3", sentThenFailed)?.item.tag, "전송됨");
  const bothSent = [
    { id: "b1", evidenceSent: true, evidence: [item("T1E1", "이전")] },
    { id: "b2", evidenceSent: true, evidence: [item("T1E1", "나중")] },
    { id: "b3", evidenceSent: undefined },
  ];
  assert.equal(resolveEvidence("T1E1", "b3", bothSent)?.item.tag, "나중");
});

test("근거 찾기: 없으면 null", () => {
  assert.equal(resolveEvidence("T9E9", "b1", [{ id: "b1", evidence: [item("T1E1")] }]), null);
});

test("표 chunkId(_t)는 kind: table로 푼다. 문단에는 kind 필드가 없다", () => {
  assert.deepEqual(parseChunkId("S6.SS3_t0"), { sectionId: "S6.SS3", index: 0, kind: "table" });
  assert.deepEqual(parseChunkId("sec-2_t1"), { sectionId: null, index: 1, kind: "table" });
  // 섹션 id에 _p·_t가 들어 있어도 마지막 표지만 본다.
  assert.deepEqual(parseChunkId("A_t1_t3"), { sectionId: "A_t1", index: 3, kind: "table" });
  assert.deepEqual(parseChunkId("A_t1_p3"), { sectionId: "A_t1", index: 3 });
  assert.equal(parseChunkId("S1_tX"), null);
  assert.equal(parseChunkId("_t1"), null);
});
