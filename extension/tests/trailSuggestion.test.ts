import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEvidenceReferences,
  missingTrailSuggestions,
  referenceArxivId,
  referenceTrailStatus,
  type EvidenceItem,
  type EvidenceReference,
  type ReferenceSource,
} from "../src/lib/retrieval/evidence.ts";

const ref = (over: Partial<EvidenceReference> & { refKey: string; title: string }): EvidenceReference => ({ authors: [], ...over });
const item = (n: number, references: EvidenceReference[]): EvidenceItem => ({
  evidenceId: `T1E${n}`,
  paperId: "2201.11903",
  paperTitle: "Chain-of-Thought",
  chunkId: `S${n}_p0`,
  rank: n,
  score: 0.8,
  preview: "본문",
  references,
});

test("referenceArxivId: arxivId 필드(버전 제거)와 arXiv 링크(abs·html·pdf)에서 신형 ID를 얻는다", () => {
  assert.equal(referenceArxivId({ arxivId: "2203.11171v2" }), "2203.11171");
  assert.equal(referenceArxivId({ arxivId: "arXiv:2203.11171" }), "2203.11171");
  assert.equal(referenceArxivId({ externalLink: "https://arxiv.org/abs/2203.11171v3" }), "2203.11171");
  assert.equal(referenceArxivId({ externalLink: "https://arxiv.org/html/2203.11171v1#S2" }), "2203.11171");
  assert.equal(referenceArxivId({ externalLink: "http://www.arxiv.org/pdf/2203.11171v2.pdf" }), "2203.11171");
  // 필드가 형식에 맞지 않으면 링크로 넘어간다.
  assert.equal(referenceArxivId({ arxivId: "cs/0601001", externalLink: "https://arxiv.org/abs/2203.11171" }), "2203.11171");
});

test("referenceArxivId: 구형 ID, arXiv가 아닌 링크, 정보 없음은 undefined다", () => {
  assert.equal(referenceArxivId({ arxivId: "cs/0601001" }), undefined);
  assert.equal(referenceArxivId({ externalLink: "https://doi.org/10.1000/xyz" }), undefined);
  assert.equal(referenceArxivId({ externalLink: "https://example.com/arxiv.org/abs/2203.11171" }), undefined);
  assert.equal(referenceArxivId({ arxivId: null, externalLink: null }), undefined);
  assert.equal(referenceArxivId({}), undefined);
});

test("buildEvidenceReferences: arXiv ID를 필드나 링크에서 얻어 싣고, 모르면 생략한다", () => {
  const src = (over: Partial<ReferenceSource>): ReferenceSource => ({ title: "T", authors: [], year: null, rawText: "raw", externalLink: null, ...over });
  const out = buildEvidenceReferences(["a", "b", "c"], {
    a: src({ title: "필드", arxivId: "2203.11171v1" }),
    b: src({ title: "링크", externalLink: "https://arxiv.org/abs/1706.03762" }),
    c: src({ title: "모름", externalLink: "https://doi.org/10.1000/xyz" }),
  });
  assert.deepEqual(out.map((r) => r.arxivId), ["2203.11171", "1706.03762", undefined]);
  assert.equal("arxivId" in out[2], false);
});

test("referenceTrailStatus: ID를 알면 in/out, 모르면 unknown이고 unknown을 없음으로 취급하지 않는다", () => {
  const ids = new Set(["1706.03762"]);
  assert.equal(referenceTrailStatus({ arxivId: "1706.03762" }, ids), "in");
  assert.equal(referenceTrailStatus({ arxivId: "2203.11171" }, ids), "out");
  assert.equal(referenceTrailStatus({}, ids), "unknown");
});

test("missingTrailSuggestions: Trail에 없는 문헌만 근거 순서대로, 같은 문헌은 한 번만 모은다", () => {
  const ids = new Set(["1706.03762"]);
  const evidence = [
    item(1, [
      ref({ refKey: "b1", title: "In trail", arxivId: "1706.03762" }),
      ref({ refKey: "b2", title: "Self-consistency", year: "2022", arxivId: "2203.11171" }),
      ref({ refKey: "b3", title: "ID 모름" }),
    ]),
    item(2, [ref({ refKey: "b9", title: "Self-consistency", arxivId: "2203.11171" }), ref({ refKey: "b4", title: "Zero-shot-CoT", arxivId: "2205.11916", link: "https://arxiv.org/abs/2205.11916v4" })]),
  ];
  const out = missingTrailSuggestions(evidence, ids);
  assert.deepEqual(out.map((s) => s.arxivId), ["2203.11171", "2205.11916"]);
  assert.equal(out[0].citedBy, 2);
  assert.equal(out[0].year, "2022");
  // 링크가 없으면 arXiv 초록 페이지, 있으면 그 링크를 쓴다.
  assert.equal(out[0].href, "https://arxiv.org/abs/2203.11171");
  assert.equal(out[1].href, "https://arxiv.org/abs/2205.11916v4");
});

test("missingTrailSuggestions: 상한을 지키고, 후보가 없거나 근거에 인용이 없으면 빈 배열이다", () => {
  const many = item(1, Array.from({ length: 5 }, (_, i) => ref({ refKey: `b${i}`, title: `P${i}`, arxivId: `2301.0000${i}` })));
  assert.equal(missingTrailSuggestions([many], new Set()).length, 3);
  assert.equal(missingTrailSuggestions([many], new Set(), 1).length, 1);
  assert.equal(missingTrailSuggestions([many], new Set(), 0).length, 0);
  // 모두 Trail에 있으면 후보가 없다. 인용 정보가 없는 근거(레거시)도 마찬가지다.
  assert.deepEqual(missingTrailSuggestions([many], new Set(many.references!.map((r) => r.arxivId!))), []);
  assert.deepEqual(missingTrailSuggestions([{ ...many, references: undefined }], new Set()), []);
});
