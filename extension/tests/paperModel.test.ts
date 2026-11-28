import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PARSER_VERSION,
  buildCachedPaper,
  buildChunks,
  buildCitations,
  normalizeCachedPaper,
  type StoredPaper,
} from "../src/lib/store/paperModel.ts";

const sections = [
  {
    sectionId: "S1",
    heading: "Introduction",
    level: 2,
    paragraphs: [
      { chunkId: "S1_p0", text: "First paragraph.", referenceIds: ["bib1", "bib2"] },
      { chunkId: "S1_p1", text: "Second paragraph.", referenceIds: [] },
    ],
  },
  {
    sectionId: "S2.SS1",
    heading: "",
    level: 3,
    paragraphs: [{ chunkId: "S2.SS1_p0", text: "Nested.", referenceIds: ["bib3"] }],
  },
];

test("buildChunks: 섹션·문단 위치와 referenceIds를 chunk에 보존한다", () => {
  const chunks = buildChunks(sections);

  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], {
    chunkId: "S1_p0",
    section: "Introduction",
    sectionId: "S1",
    paragraphIndex: 0,
    text: "First paragraph.",
    referenceIds: ["bib1", "bib2"],
  });
  assert.equal(chunks[1].paragraphIndex, 1);
  assert.equal(chunks[2].section, "Untitled Section");
  assert.equal(chunks[2].sectionId, "S2.SS1");
});

test("buildChunks: referenceIds는 원본 배열과 분리된 복사본이다", () => {
  const source = [{ ...sections[0], paragraphs: [{ ...sections[0].paragraphs[0] }] }];
  const [chunk] = buildChunks(source);

  assert.notEqual(chunk.referenceIds, source[0].paragraphs[0].referenceIds);
  source[0].paragraphs[0].referenceIds.push("bib9");
  assert.deepEqual(chunk.referenceIds, ["bib1", "bib2"]);
});

test("buildCitations: targetRef는 버리고 refKey와 chunk 연결만 남긴다", () => {
  const [matched, unmatched] = buildCitations([
    {
      citationKey: "bib.bib1",
      refKey: "bib1",
      anchorText: "[1]",
      contextSentence: "As shown in [1], X holds.",
      sectionId: "S1",
      sectionHeading: "Introduction",
      chunkId: "S1_p0",
      targetRef: { id: "bib.bib1" } as never,
    },
    {
      citationKey: "bib.bib99",
      refKey: null,
      anchorText: "[99]",
      contextSentence: "Unknown [99].",
      sectionId: null,
      sectionHeading: "Body",
      chunkId: null,
      targetRef: null,
    },
  ]);

  assert.equal("targetRef" in matched, false);
  assert.equal(matched.refKey, "bib1");
  assert.equal(matched.chunkId, "S1_p0");
  assert.equal(unmatched.refKey, null);
  assert.equal(unmatched.chunkId, null);
});

test("buildCachedPaper: 필수 필드를 채우고 structured clone 가능한 평문 객체를 만든다", () => {
  const paper = buildCachedPaper({
    paperId: "2401.12345",
    arxivId: "2401.12345",
    sourceUrl: "https://arxiv.org/html/2401.12345v2",
    sections,
    now: 1000,
  });

  assert.equal(paper.title, "2401.12345", "title이 없으면 paperId로 대체");
  assert.equal(paper.parserVersion, PARSER_VERSION);
  assert.equal(paper.parsedAt, 1000);
  assert.deepEqual(paper.identifiers, { arxivId: "2401.12345" });
  assert.equal(paper.chunks.length, 3);
  assert.deepEqual(paper.citations, []);
  assert.deepEqual(structuredClone(paper), paper);
});

test("normalizeCachedPaper: 레거시 레코드는 chunkId에서 위치를 복원하고 parserVersion 1로 표시한다", () => {
  const legacy: StoredPaper = {
    paperId: "2401.12345v2",
    identifiers: { arxivId: "2401.12345v2" },
    title: "Old",
    sourceUrl: "https://arxiv.org/html/2401.12345v2",
    parsedAt: 1,
    references: {},
    chunks: [
      { chunkId: "S3.SS1_p4", section: "Method", text: "t" },
      { chunkId: "sec_p1_p2", section: "X", text: "u" },
    ],
  };

  const normalized = normalizeCachedPaper(legacy);

  assert.equal(normalized.parserVersion, 1);
  assert.deepEqual(normalized.citations, []);
  assert.equal(normalized.chunks[0].sectionId, "S3.SS1");
  assert.equal(normalized.chunks[0].paragraphIndex, 4);
  assert.deepEqual(normalized.chunks[0].referenceIds, []);
  // sectionId 자체에 "_p"가 들어 있어도 마지막 "_p<숫자>"만 순번으로 본다
  assert.equal(normalized.chunks[1].sectionId, "sec_p1");
  assert.equal(normalized.chunks[1].paragraphIndex, 2);
});

test("normalizeCachedPaper: 현재 모델 레코드는 값을 바꾸지 않는다", () => {
  const current = buildCachedPaper({
    paperId: "2401.12345",
    sourceUrl: "u",
    sections,
    now: 5,
  });

  assert.deepEqual(normalizeCachedPaper(current), current);
});
