import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Bm25Retriever,
  DenseRetriever,
  HybridRetriever,
  InMemoryEmbeddingStore,
  PassthroughRetriever,
  RerankingRetriever,
  chunkKey,
  compareRetrievers,
  defaultTokenizer,
  evaluateRetriever,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  reciprocalRank,
  reciprocalRankFusion,
  textFingerprint,
  toEvidenceItems,
  buildEvidenceReferences,
  referenceOpenTarget,
  MAX_EVIDENCE_REFERENCES,
  EVIDENCE_PREVIEW_CHARS,
  type Embedder,
  type EvalCase,
  type Reranker,
} from "../src/lib/retrieval/index.ts";
import type { TrailChunk } from "../src/lib/store/globalPaperCache.ts";

function chunk(paperId: string, chunkId: string, text: string): TrailChunk {
  return {
    paperId,
    paperTitle: `Title ${paperId}`,
    chunkId,
    section: "Section",
    sectionId: "S1",
    paragraphIndex: 0,
    text,
    referenceIds: ["bib1"],
  };
}

const approx = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} !== ${expected}`);

const keys = (r: { contexts: Array<{ paperId: string; chunkId: string }> }) =>
  r.contexts.map(chunkKey);

// ───────────────────────── tokenizer

test("defaultTokenizer: 소문자화, 문자·숫자 분리, 길이 1 제거", () => {
  assert.deepEqual(defaultTokenizer("BERT-based Model, v2 (a 5x)!"), [
    "bert",
    "based",
    "model",
    "v2",
    "5x",
  ]);
  assert.deepEqual(defaultTokenizer(""), []);
});

test("defaultTokenizer: 한글 조사가 붙은 영어 용어를 문자 체계 경계에서 분리한다", () => {
  // 조사 "의", "은"은 길이 1이라 제거된다
  assert.deepEqual(defaultTokenizer("Transformer의 attention은 어떻게 동작해?"), [
    "transformer",
    "attention",
    "어떻게",
    "동작해",
  ]);
  // 숫자·하이픈이 섞인 용어, 한자·가나도 한글과 섞이지 않는다
  assert.deepEqual(defaultTokenizer("GPT-4는 ResNet50을"), ["gpt", "resnet50"]);
  assert.deepEqual(defaultTokenizer("深層学習とBERT"), ["深層学習", "bert"]);
});

// ───────────────────────── BM25

const bm25Corpus = [
  chunk("P1", "S1_p0", "apple banana"),
  chunk("P1", "S1_p1", "apple apple cherry"),
  chunk("P2", "S1_p0", "date"),
];

test("BM25: 손으로 계산한 점수와 일치한다", async () => {
  // N=3, avgdl=2, df(apple)=2 → idf=ln(1.6)
  // d1: tf=1, dl=2 → 2.5/(1+1.5*1)=1
  // d2: tf=2, dl=3 → 5/(2+1.5*1.375)=5/4.0625
  const result = await new Bm25Retriever().retrieve({ text: "apple", topK: 5 }, bm25Corpus);
  assert.deepEqual(keys(result), ["P1#S1_p1", "P1#S1_p0"]);
  approx(result.contexts[0].score, Math.log(1.6) * (5 / 4.0625));
  approx(result.contexts[1].score, Math.log(1.6) * 1);
  assert.deepEqual(
    result.contexts.map((c) => c.rank),
    [1, 2]
  );
  assert.equal(result.candidateCount, 3);
  assert.match(result.strategy, /^bm25\(/);
});

test("BM25: 희소한 용어가 흔한 용어보다 큰 가중을 받는다", async () => {
  const corpus = [
    chunk("P", "a", "model model model training"),
    chunk("P", "b", "model data"),
    chunk("P", "c", "model transformer"),
    chunk("P", "d", "model data"),
  ];
  const result = await new Bm25Retriever().retrieve({ text: "model transformer" }, corpus);
  assert.equal(result.contexts[0].chunkId, "c");
});

test("BM25: 질의 용어가 없는 chunk는 제외하고, 질의가 비면 빈 결과", async () => {
  const bm25 = new Bm25Retriever();
  assert.deepEqual(keys(await bm25.retrieve({ text: "zebra" }, bm25Corpus)), []);
  assert.deepEqual(keys(await bm25.retrieve({ text: "!!" }, bm25Corpus)), []);
  assert.deepEqual(keys(await bm25.retrieve({ text: "apple" }, [])), []);
});

test("BM25: 점수가 같으면 입력 순서를 따르고, 논문이 달라도 chunkId가 같은 chunk를 구분한다", async () => {
  const corpus = [chunk("P1", "S1_p0", "alpha"), chunk("P2", "S1_p0", "alpha")];
  const result = await new Bm25Retriever().retrieve({ text: "alpha" }, corpus);
  assert.deepEqual(keys(result), ["P1#S1_p0", "P2#S1_p0"]);
});

test("BM25: topK 적용과 잘못된 인자 검증", async () => {
  const bm25 = new Bm25Retriever();
  const result = await bm25.retrieve({ text: "apple", topK: 1 }, bm25Corpus);
  assert.equal(result.contexts.length, 1);
  await assert.rejects(() => bm25.retrieve({ text: "apple", topK: 0 }, bm25Corpus), RangeError);
  assert.throws(() => new Bm25Retriever({ b: 2 }), RangeError);
});

test("결과는 문헌·섹션·인용 메타데이터를 보존한다", async () => {
  const result = await new Bm25Retriever().retrieve({ text: "date" }, bm25Corpus);
  assert.deepEqual(result.contexts[0], {
    paperId: "P2",
    chunkId: "S1_p0",
    text: "date",
    sectionHeading: "Section",
    referenceIds: ["bib1"],
    score: result.contexts[0].score,
    rank: 1,
  });
});

// ───────────────────────── Passthrough

test("Passthrough: 입력 순서대로 빈 텍스트를 건너뛰고 topK개", async () => {
  const corpus = [chunk("P", "a", "  "), chunk("P", "b", "x1"), chunk("P", "c", "x2")];
  const result = await new PassthroughRetriever().retrieve({ text: "무엇이든", topK: 2 }, corpus);
  assert.deepEqual(keys(result), ["P#b", "P#c"]);
});

// ───────────────────────── Dense

/** 동의어가 같은 차원에 매핑되는 가짜 임베딩. 어휘가 달라도 의미가 같으면 유사하다. */
function fakeEmbedder(calls: string[][] = []): Embedder {
  const dim: Record<string, number> = {
    car: 0,
    automobile: 0,
    vehicle: 0,
    apple: 1,
    banana: 1,
    orbit: 2,
  };
  return {
    modelId: "fake-v1",
    async embed(texts) {
      calls.push(texts);
      return texts.map((t) => {
        const v = [0, 0, 0];
        for (const w of defaultTokenizer(t)) if (w in dim) v[dim[w]] += 1;
        return v;
      });
    },
  };
}

const semanticCorpus = [
  chunk("P", "fruit", "apple banana"),
  chunk("P", "car", "car engine"),
  chunk("P", "space", "orbit"),
];

test("Dense: 어휘가 달라도 의미가 같은 chunk를 찾는다 (BM25는 못 찾는다)", async () => {
  const query = { text: "automobile", topK: 3 };
  const dense = await new DenseRetriever({ embedder: fakeEmbedder() }).retrieve(query, semanticCorpus);
  assert.equal(dense.contexts[0].chunkId, "car");
  approx(dense.contexts[0].score, 1);
  const bm25 = await new Bm25Retriever().retrieve(query, semanticCorpus);
  assert.deepEqual(keys(bm25), []);
});

test("Dense: chunk 임베딩은 캐시되고, 본문이 바뀌면 다시 계산한다", async () => {
  const calls: string[][] = [];
  const store = new InMemoryEmbeddingStore();
  const dense = new DenseRetriever({ embedder: fakeEmbedder(calls), store });

  await dense.retrieve({ text: "car" }, semanticCorpus);
  // 첫 호출: chunk 3개 한 배치 + 질의 1개
  assert.deepEqual(calls.map((c) => c.length), [3, 1]);
  assert.equal(store.size("fake-v1|doc:"), 3);

  calls.length = 0;
  await dense.retrieve({ text: "orbit" }, semanticCorpus);
  assert.deepEqual(calls.map((c) => c.length), [1], "chunk는 캐시에서 읽고 질의만 임베딩");

  calls.length = 0;
  const changed = [...semanticCorpus.slice(0, 2), chunk("P", "space", "orbit satellite")];
  await dense.retrieve({ text: "orbit" }, changed);
  assert.deepEqual(calls.map((c) => c.length), [1, 1], "바뀐 chunk 하나와 질의");
  assert.notEqual(textFingerprint("orbit"), textFingerprint("orbit satellite"));
});

test("Dense: batchSize, 접두어, 빈 텍스트 제외", async () => {
  const calls: string[][] = [];
  const dense = new DenseRetriever({
    embedder: fakeEmbedder(calls),
    batchSize: 2,
    queryPrefix: "query: ",
    documentPrefix: "passage: ",
  });
  const corpus = [...semanticCorpus, chunk("P", "empty", "   ")];
  await dense.retrieve({ text: "car" }, corpus);
  assert.deepEqual(calls.map((c) => c.length), [2, 1, 1]);
  assert.ok(calls[0].every((t) => t.startsWith("passage: ")));
  assert.equal(calls[2][0], "query: car");
});

test("Dense: 잘못된 임베딩 출력은 오류로 드러낸다", async () => {
  const badLength: Embedder = { modelId: "bad", embed: async () => [[1, 0]] };
  await assert.rejects(
    () => new DenseRetriever({ embedder: badLength }).retrieve({ text: "x1" }, semanticCorpus),
    /3개 입력에 1개/
  );
  const nan: Embedder = { modelId: "nan", embed: async (t) => t.map(() => [Number.NaN]) };
  await assert.rejects(
    () => new DenseRetriever({ embedder: nan }).retrieve({ text: "x1" }, semanticCorpus),
    /유한한 숫자/
  );
  const store = new InMemoryEmbeddingStore();
  await new DenseRetriever({ embedder: fakeEmbedder(), store }).retrieve({ text: "car" }, semanticCorpus);
  const sameIdOtherDim: Embedder = { modelId: "fake-v1", embed: async (t) => t.map(() => [1, 0]) };
  await assert.rejects(
    () => new DenseRetriever({ embedder: sameIdOtherDim, store }).retrieve({ text: "car" }, semanticCorpus),
    /차원이 다르다/
  );
});

// ───────────────────────── RRF / Hybrid

test("reciprocalRankFusion: 손으로 계산한 점수", () => {
  const fused = reciprocalRankFusion([["a", "b", "c"], ["c", "b", "a"]], 60);
  approx(fused.get("a") as number, 1 / 61 + 1 / 63);
  approx(fused.get("c") as number, 1 / 63 + 1 / 61);
  approx(fused.get("b") as number, 2 / 62);
  assert.ok((fused.get("a") as number) > (fused.get("b") as number));

  const single = reciprocalRankFusion([["a", "a", "b"]], 0);
  approx(single.get("a") as number, 1, 1e-12);
  approx(single.get("b") as number, 1 / 3, 1e-12);
});

test("Hybrid: BM25가 놓친 의미 일치 chunk를 Dense가 보완하고, 단계별 후보가 남는다", async () => {
  const corpus = [
    chunk("P", "lex", "automobile industry report"),
    chunk("P", "sem", "car engine"),
    chunk("P", "noise", "orbit"),
  ];
  const bm25 = new Bm25Retriever();
  const dense = new DenseRetriever({ embedder: fakeEmbedder() });
  const hybrid = new HybridRetriever([bm25, dense], { candidatesPerRetriever: 3 });

  const query = { text: "automobile", topK: 3 };
  assert.deepEqual(keys(await bm25.retrieve(query, corpus)), ["P#lex"]);

  const result = await hybrid.retrieve(query, corpus);
  assert.ok(keys(result).includes("P#sem"));
  assert.equal(result.contexts[0].chunkId, "lex", "두 목록 모두 상위인 chunk가 가장 위");
  assert.deepEqual(Object.keys(result.stages ?? {}), [bm25.name, dense.name]);
  assert.deepEqual(
    result.stages?.[bm25.name].map((c) => c.chunkId),
    ["lex"]
  );
  assert.match(result.strategy, /^rrf\(/);
});

test("Hybrid: Retriever 2개 미만이거나 이름이 중복되면 거부", () => {
  assert.throws(() => new HybridRetriever([new Bm25Retriever()]), RangeError);
  assert.throws(() => new HybridRetriever([new Bm25Retriever(), new Bm25Retriever()]), /중복/);
});

// ───────────────────────── Reranking

const poolCorpus = [
  chunk("P", "c1", "topic alpha"),
  chunk("P", "c2", "topic alpha alpha"),
  chunk("P", "c3", "topic"),
  chunk("P", "c4", "other topic words here"),
];

function scoreById(scores: Record<string, number>): Reranker {
  return {
    name: "table",
    score: async (_q, candidates) => candidates.map((c) => scores[c.chunkId] ?? 0),
  };
}

test("Reranking: 후보 풀 안에서 순서를 바꾸고, 재정렬 전 후보를 stages에 남긴다", async () => {
  const base = new Bm25Retriever();
  const reranked = new RerankingRetriever(base, scoreById({ c3: 9, c1: 5 }), { candidatePool: 4 });
  const result = await reranked.retrieve({ text: "topic alpha", topK: 2 }, poolCorpus);
  assert.deepEqual(keys(result), ["P#c3", "P#c1"]);
  assert.deepEqual(result.contexts.map((c) => c.score), [9, 5]);
  assert.equal(result.stages?.[base.name].length, 4);
  assert.match(result.strategy, /bm25.*\+table\(pool=4\)/);
});

test("Reranking: 후보 풀 밖의 근거는 복구할 수 없다", async () => {
  const base = new Bm25Retriever();
  // c4가 가장 높은 점수를 받게 하지만, pool=2이면 c4는 1차 후보에 없다
  const reranker = scoreById({ c4: 100 });
  const small = await new RerankingRetriever(base, reranker, { candidatePool: 2 }).retrieve(
    { text: "topic alpha", topK: 1 },
    poolCorpus
  );
  assert.ok(!keys(small).includes("P#c4"));
  const large = await new RerankingRetriever(base, reranker, { candidatePool: 4 }).retrieve(
    { text: "topic alpha", topK: 1 },
    poolCorpus
  );
  assert.deepEqual(keys(large), ["P#c4"]);
});

test("Reranking: 점수 개수가 맞지 않거나 유한하지 않으면 오류", async () => {
  const base = new Bm25Retriever();
  const short: Reranker = { name: "short", score: async () => [1] };
  await assert.rejects(
    () => new RerankingRetriever(base, short).retrieve({ text: "topic alpha" }, poolCorpus),
    /유한한 점수/
  );
  const nan: Reranker = { name: "nan", score: async (_q, c) => c.map(() => Number.NaN) };
  await assert.rejects(
    () => new RerankingRetriever(base, nan).retrieve({ text: "topic alpha" }, poolCorpus),
    /유한한 점수/
  );
});

test("Reranking: 후보가 없으면 reranker를 호출하지 않는다", async () => {
  let called = false;
  const spy: Reranker = {
    name: "spy",
    score: async () => {
      called = true;
      return [];
    },
  };
  const result = await new RerankingRetriever(new Bm25Retriever(), spy).retrieve(
    { text: "zebra" },
    poolCorpus
  );
  assert.deepEqual(result.contexts, []);
  assert.equal(called, false);
});

// ───────────────────────── 평가 지표

test("지표: 손으로 계산한 값", () => {
  const ranked = ["x", "r1", "y", "r2"];
  const relevant = { r1: 1, r2: 1, r3: 1 };
  approx(recallAtK(ranked, relevant, 2), 1 / 3);
  approx(recallAtK(ranked, relevant, 4), 2 / 3);
  approx(precisionAtK(ranked, relevant, 2), 1 / 2);
  approx(precisionAtK(["r1"], relevant, 4), 1 / 4, 1e-12); // 결과가 K보다 적어도 분모는 K
  approx(reciprocalRank(ranked, relevant), 1 / 2);
  approx(reciprocalRank(["x"], relevant), 0);

  // DCG@4 = 1/log2(3) + 1/log2(5), IDCG@4 = 1 + 1/log2(3) + 1/log2(4)
  const dcg = 1 / Math.log2(3) + 1 / Math.log2(5);
  const idcg = 1 + 1 / Math.log2(3) + 1 / Math.log2(4);
  approx(ndcgAtK(ranked, relevant, 4), dcg / idcg);
  approx(ndcgAtK(["r1", "r2", "r3"], relevant, 3), 1);
});

test("지표: 등급이 있는 NDCG와 정답 없는 질문", () => {
  // 등급 2짜리가 2위에 있으면 이상적 순서보다 낮다
  const relevant = { a: 1, b: 2 };
  const dcg = 1 / Math.log2(2) + 2 / Math.log2(3);
  const idcg = 2 / Math.log2(2) + 1 / Math.log2(3);
  approx(ndcgAtK(["a", "b"], relevant, 2), dcg / idcg);
  assert.throws(() => recallAtK(["a"], {}, 1), /정의할 수 없다/);
});

// ───────────────────────── 평가 실행

const evalCorpus = [
  chunk("P1", "s1", "transformer attention mechanism"),
  chunk("P1", "s2", "training data and optimizer settings"),
  chunk("P2", "s1", "attention is all you need"),
  chunk("P2", "s2", "convolutional networks for images"),
];

const evalCases: EvalCase[] = [
  { id: "q1", query: "attention mechanism", relevant: { "P1#s1": 1, "P2#s1": 1 } },
  { id: "q2", query: "optimizer", relevant: { "P1#s2": 1 } },
];

test("evaluateRetriever: 지표를 질문별·평균으로 계산한다", async () => {
  const { summary, perCase } = await evaluateRetriever(new Bm25Retriever(), evalCases, evalCorpus, {
    ks: [1, 2],
  });
  assert.equal(summary.cases, 2);
  assert.deepEqual(perCase[1].rankedKeys, ["P1#s2"]);
  approx(perCase[1].recallAtK[1], 1);
  approx(perCase[0].recallAtK[2], 1);
  approx(summary.mrr, 1);
  approx(summary.recallAtK[2], 1);
  assert.equal(summary.casesWithMissingGold, 0);
  assert.ok(summary.meanElapsedMs >= 0);
});

test("evaluateRetriever: 검색 범위를 질문별로 바꿀 수 있고, 코퍼스에 없는 정답을 보고한다", async () => {
  const { perCase } = await evaluateRetriever(
    new Bm25Retriever(),
    [evalCases[0]],
    () => evalCorpus.filter((c) => c.paperId === "P1"),
    { ks: [2] }
  );
  assert.equal(perCase[0].missingGold, 1);
  approx(perCase[0].recallAtK[2], 1 / 2);
});

test("evaluateRetriever: 정답이 없거나 id가 중복된 질문은 거부", async () => {
  await assert.rejects(
    () => evaluateRetriever(new Bm25Retriever(), [{ id: "x", query: "q", relevant: {} }], evalCorpus),
    /정답 chunk가 없다/
  );
  await assert.rejects(
    () => evaluateRetriever(new Bm25Retriever(), [evalCases[0], evalCases[0]], evalCorpus),
    /중복/
  );
  await assert.rejects(
    () => evaluateRetriever(new Bm25Retriever(), evalCases, evalCorpus, { ks: [0] }),
    RangeError
  );
});

test("compareRetrievers: 전략별 보고서를 같은 조건으로 만든다", async () => {
  const reports = await compareRetrievers(
    [new PassthroughRetriever(), new Bm25Retriever()],
    evalCases,
    evalCorpus,
    { ks: [1] }
  );
  assert.deepEqual(
    reports.map((r) => r.summary.strategy),
    ["passthrough", reports[1].summary.strategy]
  );
  assert.ok(reports[1].summary.recallAtK[1] >= reports[0].summary.recallAtK[1]);
});

// ───────────────────────── 검색 근거(UI용)

test("toEvidenceItems: 순위·점수·출처 위치를 유지하고 제목·근거 ID를 붙인다", () => {
  const items = toEvidenceItems(
    [
      { paperId: "p1", chunkId: "c2", text: "first   text\nwith  spaces", sectionHeading: "Intro", referenceIds: [], score: 0.8, rank: 1 },
      { paperId: "p2", chunkId: "c9", text: "second", referenceIds: ["bib1"], score: 0.5, rank: 2 },
    ],
    new Map([["p1", "Paper One"]]),
    new Map([["p1#c2", "T1E1"], ["p2#c9", "T1E2"]])
  );
  assert.deepEqual(items, [
    { evidenceId: "T1E1", paperId: "p1", paperTitle: "Paper One", chunkId: "c2", sectionHeading: "Intro", rank: 1, score: 0.8, preview: "first text with spaces" },
    // 제목을 모르면 paperId로 대신한다
    { evidenceId: "T1E2", paperId: "p2", paperTitle: "p2", chunkId: "c9", sectionHeading: undefined, rank: 2, score: 0.5, preview: "second" },
  ]);
});

test("toEvidenceItems: 전송하지 않은 chunk는 제외하고, 긴 본문은 미리보기 길이로 자른다", () => {
  const long = "a".repeat(EVIDENCE_PREVIEW_CHARS + 50);
  const items = toEvidenceItems(
    [
      { paperId: "p", chunkId: "c", text: long, referenceIds: [], score: 1, rank: 1 },
      { paperId: "p", chunkId: "dropped", text: "x", referenceIds: [], score: 0.9, rank: 2 },
    ],
    new Map(),
    new Map([["p#c", "T1E1"]])
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].preview.length, EVIDENCE_PREVIEW_CHARS + 1);
  assert.ok(items[0].preview.endsWith("…"));
  assert.deepEqual(toEvidenceItems([], new Map(), new Map()), []);
});

const refItem = (over: Record<string, unknown> = {}) => ({
  title: "Neural Machine Translation by Jointly Learning to Align and Translate",
  authors: ["Bahdanau", "Cho", "Bengio", "Extra Author"],
  year: "2014",
  rawText: "raw",
  externalLink: "https://arxiv.org/abs/1409.0473",
  ...over,
});

test("buildEvidenceReferences: referenceIds 순서를 유지하고 저자는 3명까지, 없는 키는 건너뛴다", () => {
  const refs = buildEvidenceReferences(["b2", "missing", "b1"], {
    b1: refItem(),
    b2: refItem({ title: "Second", authors: ["A"], year: null, externalLink: null }),
  });
  assert.deepEqual(refs, [
    { refKey: "b2", title: "Second", authors: ["A"] },
    {
      refKey: "b1",
      title: "Neural Machine Translation by Jointly Learning to Align and Translate",
      authors: ["Bahdanau", "Cho", "Bengio"],
      year: "2014",
      link: "https://arxiv.org/abs/1409.0473",
      arxivId: "1409.0473",
    },
  ]);
  assert.deepEqual(buildEvidenceReferences(["b1"], undefined), []);
});

test("buildEvidenceReferences: 제목이 없으면 원문 텍스트를 쓰고, http(s)가 아닌 링크는 버리며, 개수를 제한한다", () => {
  const refs = buildEvidenceReferences(["a", "b", "c"], {
    a: refItem({ title: null, rawText: "  Raw   citation text  ", externalLink: "javascript:alert(1)" }),
    b: refItem({ title: null, rawText: "" }),
    c: refItem({ externalLink: "not a url" }),
  });
  assert.equal(refs.length, 2);
  assert.equal(refs[0].title, "Raw citation text");
  assert.equal("link" in refs[0], false);
  assert.equal("link" in refs[1], false);

  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`r${i}`, refItem({ title: `Title ${i} long enough` })]));
  assert.equal(buildEvidenceReferences(Object.keys(many), many).length, MAX_EVIDENCE_REFERENCES);
});

test("buildEvidenceReferences: 논문이 붙인 번호는 label에서 읽고, 번호 방식이 아니면 생략한다", () => {
  const refs = buildEvidenceReferences(["bib3", "bib23", "auth"], {
    bib3: refItem({ title: "Massive exploration of neural machine translation architectures", label: "[3]" }),
    bib23: refItem({ title: "Multi-task sequence to sequence learning", label: "[23]" }),
    auth: refItem({ title: "Author-year style", label: "Vaswani et al. (2017)" }),
  });
  assert.deepEqual(refs.map((r) => r.number), ["3", "23", undefined]);
  assert.equal("number" in refs[2], false);
});

test("toEvidenceItems: referencesByPaper가 있으면 chunk가 인용한 문헌을 싣고, 인용이 없으면 필드를 만들지 않는다", () => {
  const items = toEvidenceItems(
    [
      { paperId: "p1", chunkId: "c1", text: "t", referenceIds: ["b1"], score: 0.9, rank: 1 },
      { paperId: "p1", chunkId: "c2", text: "t", referenceIds: [], score: 0.8, rank: 2 },
    ],
    new Map(),
    new Map([["p1#c1", "T1E1"], ["p1#c2", "T1E2"]]),
    new Map([["p1", { b1: refItem() }]])
  );
  assert.equal(items[0].references?.[0].refKey, "b1");
  assert.equal("references" in items[1], false);
});

test("referenceOpenTarget: 링크가 있으면 그대로, 없으면 arXiv 제목 검색, 제목이 너무 짧으면 없음", () => {
  assert.deepEqual(referenceOpenTarget({ title: "x", link: "https://doi.org/10.1/abc" }), { href: "https://doi.org/10.1/abc", kind: "direct" });
  const search = referenceOpenTarget({ title: "Attention is all you need" });
  assert.equal(search?.kind, "search");
  assert.equal(search?.href, "https://arxiv.org/search/?searchtype=title&query=Attention%20is%20all%20you%20need");
  assert.equal(referenceOpenTarget({ title: "Short" }), null);
  // 허용하지 않는 스킴은 링크로 취급하지 않고 제목 검색으로 대체한다
  assert.equal(referenceOpenTarget({ title: "Some long enough title", link: "javascript:alert(1)" })?.kind, "search");
});
