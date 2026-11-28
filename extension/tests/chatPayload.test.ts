import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_EVIDENCE,
  MAX_EVIDENCE_TEXT,
  buildChatPayload,
  cleanEvidenceText,
  makeEvidenceId,
} from "../src/lib/chat/chatPayload.ts";
import { consumeSse } from "../src/lib/chat/sse.ts";
import type { RetrievedContext } from "../src/lib/retrieval/types.ts";
import type { ReferenceItem } from "../src/lib/types/index.ts";

function ref(over: Partial<ReferenceItem> = {}): ReferenceItem {
  return {
    id: "bib.bib3",
    authors: ["A. Author", "B. Writer"],
    title: "Cited Paper",
    publication: "Some Venue",
    year: "2016",
    label: "[3]",
    rawText: "RAW TEXT MUST NOT LEAK",
    externalLink: "https://example.org/leak",
    doi: "10.1/leak",
    arxivId: "1602.00001",
    ...over,
  } as ReferenceItem;
}

function ctx(over: Partial<RetrievedContext> = {}): RetrievedContext {
  return {
    paperId: "1706.03762",
    chunkId: "S2_p3",
    text: "The encoder   follows\nprior work [3].",
    sectionHeading: "Model Architecture",
    referenceIds: ["bib.bib3"],
    score: 0.77,
    rank: 1,
    ...over,
  };
}

const base = {
  conversationId: "conv-00000001",
  question: "  왜 [3]을 인용했나요?  ",
  turn: 2,
};

test("buildChatPayload: 승인된 필드만 만든다(점수, rawText, URL, DOI는 제외)", () => {
  const payload = buildChatPayload({
    ...base,
    contexts: [ctx()],
    referencesByPaper: new Map([["1706.03762", { "bib.bib3": ref() }]]),
  });
  assert.deepEqual(Object.keys(payload).sort(), ["conversationId", "evidence", "question", "references"]);
  assert.equal(payload.question, "왜 [3]을 인용했나요?");
  assert.deepEqual(payload.evidence, [
    {
      evidenceId: "T2E1",
      paperId: "1706.03762",
      chunkId: "S2_p3",
      text: "The encoder follows prior work [3].",
      referenceIds: ["bib.bib3"],
      sectionHeading: "Model Architecture",
    },
  ]);
  assert.deepEqual(payload.references, [
    { paperId: "1706.03762", refKey: "bib.bib3", label: "[3]", title: "Cited Paper", authors: ["A. Author", "B. Writer"], year: "2016" },
  ]);
  const wire = JSON.stringify(payload);
  for (const leak of ["RAW TEXT", "example.org", "10.1/leak", "1602.00001", "0.77", "score", "rank"]) {
    assert.ok(!wire.includes(leak), `전송 본문에 ${leak}가 있다`);
  }
});

test("buildChatPayload: 근거가 인용하지 않은 참고문헌은 보내지 않고, 같은 항목은 한 번만 보낸다", () => {
  const refs = { "bib.bib3": ref(), "bib.bib9": ref({ id: "bib.bib9", label: "[9]", title: "Never cited here" }) };
  const payload = buildChatPayload({
    ...base,
    contexts: [ctx(), ctx({ chunkId: "S2_p4", rank: 2 })],
    referencesByPaper: new Map([["1706.03762", refs]]),
  });
  assert.deepEqual(payload.references.map((r) => r.refKey), ["bib.bib3"]);
});

test("buildChatPayload: 같은 refKey라도 논문이 다르면 따로 보낸다", () => {
  const payload = buildChatPayload({
    ...base,
    contexts: [ctx(), ctx({ paperId: "2001.00001", chunkId: "S1_p1", rank: 2 })],
    referencesByPaper: new Map([
      ["1706.03762", { "bib.bib3": ref() }],
      ["2001.00001", { "bib.bib3": ref({ title: "Other Paper" }) }],
    ]),
  });
  assert.deepEqual(
    payload.references.map((r) => [r.paperId, r.title]),
    [["1706.03762", "Cited Paper"], ["2001.00001", "Other Paper"]]
  );
});

test("buildChatPayload: 서지정보를 모르는 참고문헌은 생략하고 null 제목은 null로 보낸다", () => {
  const payload = buildChatPayload({
    ...base,
    contexts: [ctx({ referenceIds: ["bib.bib3", "bib.missing"] })],
    referencesByPaper: new Map([["1706.03762", { "bib.bib3": ref({ title: null, year: null, authors: [] }) }]]),
  });
  assert.equal(payload.evidence[0].referenceIds.length, 2);
  assert.deepEqual(payload.references, [
    { paperId: "1706.03762", refKey: "bib.bib3", label: "[3]", title: null, authors: [], year: null },
  ]);
});

test("buildChatPayload: 빈 본문은 거르고, 근거가 없거나 질문이 비면 오류, 근거 수·본문 길이는 한도로 자른다", () => {
  assert.throws(() => buildChatPayload({ ...base, contexts: [], referencesByPaper: new Map() }), /근거가 없다/);
  assert.throws(
    () => buildChatPayload({ ...base, contexts: [ctx({ text: "  \n " })], referencesByPaper: new Map() }),
    /근거가 없다/
  );
  assert.throws(() => buildChatPayload({ ...base, question: "  ", contexts: [ctx()], referencesByPaper: new Map() }), /질문/);
  assert.throws(
    () => buildChatPayload({ ...base, question: "q".repeat(2001), contexts: [ctx()], referencesByPaper: new Map() }),
    RangeError
  );

  const many = Array.from({ length: MAX_EVIDENCE + 3 }, (_, i) => ctx({ chunkId: `c${i}`, rank: i + 1, referenceIds: [] }));
  const payload = buildChatPayload({ ...base, contexts: many, referencesByPaper: new Map() });
  assert.equal(payload.evidence.length, MAX_EVIDENCE);
  assert.deepEqual(payload.evidence.map((e) => e.evidenceId).slice(0, 2), ["T2E1", "T2E2"]);

  assert.equal(cleanEvidenceText("a".repeat(MAX_EVIDENCE_TEXT + 10)).length, MAX_EVIDENCE_TEXT);
  assert.equal(makeEvidenceId(3, 0), "T3E1");
});

test("consumeSse: 이벤트를 읽고 완성되지 않은 꼬리는 남긴다", () => {
  const first = consumeSse('data: {"chunk": "안"}\n\ndata: {"chunk": "녕"}\n\ndata: {"chu');
  assert.deepEqual(first.events, [{ kind: "chunk", text: "안" }, { kind: "chunk", text: "녕" }]);
  assert.equal(first.rest, 'data: {"chu');
  const second = consumeSse(first.rest + 'nk": "!"}\n\ndata: {"done": true}\n\n');
  assert.deepEqual(second.events, [{ kind: "chunk", text: "!" }, { kind: "done" }]);
  assert.equal(second.rest, "");
});

test("consumeSse: 오류 이벤트를 전달하고 알 수 없는 입력은 무시한다", () => {
  const { events } = consumeSse(
    'data: {"error": "실패"}\n\n: comment\n\ndata: not-json\n\ndata: {"unknown": 1}\n\ndata: 42\n\n'
  );
  assert.deepEqual(events, [{ kind: "error", message: "실패" }]);
});
