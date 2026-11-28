/**
 * 질문 그대로 검색하는 경로(Decisions 하이브리드의 단일 질문 경로, 폴백 경로)에서 chunk 임베딩 입력과 근거 선택 방식을 비교한다.
 *
 *   node run_retrieval_variants.mjs <qasper.jsonl> [--gold first|union] [--cache dir] [--ko qasper_ko_sample.jsonl] [--out file]
 *
 * 비교 대상(모두 질문 원문, 제품과 같은 multilingual-e5-small q8, 계획기 없음):
 *  - base-K          : 본문만 임베딩, 상위 K개 (제품 현재 동작은 K=5)
 *  - heading-K       : `passage: {섹션 제목}\n{본문}` 임베딩(run_planned.mjs --heading-prefix와 같은 입력), 상위 K개
 *  - base+next2      : base 상위 5개에 상위 2개 hit 각각의 "같은 섹션 다음 문단"을 덧붙임(최대 7개)
 *  - base+nextFirst  : base 상위 5개 중 섹션의 첫 문단인 hit만 다음 문단을 덧붙임(섹션 도입 문단이 걸린 경우를 겨냥)
 *  - heading+nextFirst: 위와 같되 제목 접두 임베딩
 * 이웃 확장은 근거 개수가 늘어나므로 같은 개수의 고정 K와 비교해야 한다. 표에 평균 근거 수와 전송 글자를 함께 적는다.
 * 짝 부트스트랩(10,000회, 질문 단위)으로 기준 대비 차이의 95% 구간을 계산한다. 구간이 0을 포함하면 차이를 주장하지 않는다.
 * Qasper 질문은 영어이고 주석자가 제목·초록만 보고 썼다. 한국어는 AI 번역 30건(검수 전)이라 경향 확인용이다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
import { keptChunks, norm, passageText, questionsWithGold } from "./qasper_eval_common.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const dataFile = args[0];
if (!dataFile) { console.error("usage: node run_retrieval_variants.mjs <qasper.jsonl> [--gold first|union] [--cache dir] [--ko ko.jsonl] [--out file]"); process.exit(1); }
const goldMode = opt("gold", "first");
const cacheDir = opt("cache", "cache_qasper");
const koFile = opt("ko", "");
const outFile = opt("out", `results_variants_${goldMode}.json`);
mkdirSync(cacheDir, { recursive: true });

env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../../../extension/public/models/", import.meta.url));
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
async function embed(texts, batch = 16) {
  const out = [];
  for (let i = 0; i < texts.length; i += batch) out.push(...(await extractor(texts.slice(i, i + batch), { pooling: "mean", normalize: true })).tolist());
  return out;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
// run_planned.mjs와 같은 캐시 키 규칙이라 같은 캐시 디렉터리를 공유할 수 있다.
async function chunkVectors(paper, chunks, heading) {
  const key = createHash("sha1").update(paper.paper_id + "|" + chunks.map((c) => c.chunk_id + c.text.length).join(",") + (heading ? "|heading" : "")).digest("hex");
  const path = `${cacheDir}/${key}.json`;
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  const vecs = await embed(chunks.map((c) => passageText(c, heading)));
  writeFileSync(path, JSON.stringify(vecs));
  return vecs;
}

const Ks = [5, 6, 7, 8, 10];
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const round = (x, d = 3) => (Number.isFinite(x) ? +x.toFixed(d) : null);

/** 순위(내림차순 점수) 위에서 이웃 확장을 적용해 선택된 chunk id 목록(순서 유지, 중복 없음)을 돌려준다. */
function selectIds(ranked, kept, policy) {
  const top = ranked.slice(0, 5).map((r) => r.i);
  const chosen = [...top];
  const add = (idx) => { const j = idx; if (j !== undefined && !chosen.includes(j)) chosen.push(j); };
  const nextInSection = (i) => (i + 1 < kept.length && kept[i + 1].section === kept[i].section ? i + 1 : undefined);
  const isFirstInSection = (i) => i === 0 || kept[i - 1].section !== kept[i].section;
  if (policy === "next2") for (const i of top.slice(0, 2)) add(nextInSection(i));
  if (policy === "nextFirst") for (const i of top) if (isFirstInSection(i)) add(nextInSection(i));
  return chosen;
}

const variantsDef = [
  ...Ks.map((K) => ({ name: `base-${K}`, heading: false, K, policy: null })),
  ...Ks.map((K) => ({ name: `heading-${K}`, heading: true, K, policy: null })),
  { name: "base+next2", heading: false, policy: "next2" },
  { name: "base+nextFirst", heading: false, policy: "nextFirst" },
  { name: "heading+next2", heading: true, policy: "next2" },
  { name: "heading+nextFirst", heading: true, policy: "nextFirst" },
];

async function evaluate(items, label) {
  // items: [{paper, kept, gold(Set of chunk ids), text}]
  const perVariant = Object.fromEntries(variantsDef.map((v) => [v.name, []]));
  const vecCache = new Map();
  for (const it of items) {
    for (const heading of [false, true]) {
      const k = `${it.paper.paper_id}|${heading}`;
      if (!vecCache.has(k)) vecCache.set(k, await chunkVectors(it.paper, it.kept, heading));
    }
    const [qv] = await embed(["query: " + it.text]);
    for (const heading of [false, true]) {
      const vecs = vecCache.get(`${it.paper.paper_id}|${heading}`);
      const ranked = it.kept.map((c, i) => ({ i, s: dot(qv, vecs[i]) })).sort((a, b) => b.s - a.s);
      for (const v of variantsDef.filter((x) => x.heading === heading)) {
        const ids = v.policy ? selectIds(ranked, it.kept, v.policy) : ranked.slice(0, v.K).map((r) => r.i);
        const found = ids.filter((i) => it.gold.has(it.kept[i].chunk_id)).length;
        perVariant[v.name].push({ recall: found / it.gold.size, hit: found > 0 ? 1 : 0, n: ids.length, chars: ids.reduce((s, i) => s + it.kept[i].text.length, 0) });
      }
    }
  }
  // 짝 부트스트랩(질문 단위). 시드를 고정해 재현 가능하게 한다.
  let seed = 12345;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const N = items.length;
  const boots = Array.from({ length: 10000 }, () => Array.from({ length: N }, () => Math.floor(rnd() * N)));
  const diff = (a, b, key = "recall") => {
    const d = perVariant[a].map((x, i) => x[key] - perVariant[b][i][key]);
    const bs = boots.map((idx) => mean(idx.map((i) => d[i]))).sort((x, y) => x - y);
    return { delta: round(mean(d)), lo: round(bs[250]), hi: round(bs[9749]), better: d.filter((x) => x > 1e-9).length, worse: d.filter((x) => x < -1e-9).length };
  };
  const rows = variantsDef.map((v) => ({
    variant: v.name, n: N,
    recall: round(mean(perVariant[v.name].map((x) => x.recall))), hit: round(mean(perVariant[v.name].map((x) => x.hit))),
    "평균 근거 수": round(mean(perVariant[v.name].map((x) => x.n)), 2), "전송 글자(천)": round(mean(perVariant[v.name].map((x) => x.chars)) / 1000, 2),
  }));
  console.log(`\n== ${label} (gold=${goldMode}, 질문 ${N}개) ==`);
  console.table(rows);
  const comparisons = [
    ["heading-5", "base-5"], ["heading-10", "base-10"],
    ["base+next2", "base-5"], ["base+nextFirst", "base-5"], ["heading+nextFirst", "heading-5"], ["heading+nextFirst", "base-5"],
  ];
  // 개수를 맞춘 비교: 이웃 확장 평균 근거 수에 가장 가까운 고정 K
  const nearestK = (name) => { const n = rows.find((r) => r.variant === name)["평균 근거 수"]; return Ks.reduce((b, k) => (Math.abs(k - n) < Math.abs(b - n) ? k : b), Ks[0]); };
  for (const [a, pre] of [["base+next2", "base"], ["base+nextFirst", "base"], ["heading+next2", "heading"], ["heading+nextFirst", "heading"]]) comparisons.push([a, `${pre}-${nearestK(a)}`]);
  const cmp = comparisons.map(([a, b]) => ({ "A": a, "B(기준)": b, ...diff(a, b), "hit 차": diff(a, b, "hit").delta }));
  console.log("\n짝 비교(A − B, recall, 95% 부트스트랩 구간):");
  console.table(cmp);
  return { label, goldMode, n: N, rows, comparisons: cmp };
}

const papers = readFileSync(dataFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const byId = new Map(papers.map((p) => [p.paper_id, p]));
const items = [];
for (const paper of papers) {
  const kept = keptChunks(paper);
  if (kept.length < 2) continue;
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  for (const q of questionsWithGold(paper, keptIds, goldMode)) items.push({ paper, kept, gold: q.gold, text: q.raw, qid: q.qid });
}
const results = { en: await evaluate(items, "Qasper 영어 질문") };

if (koFile) {
  const samples = readFileSync(koFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const byQ = new Map(items.map((it) => [`${it.paper.paper_id}|${it.qid}`, it]));
  const koItems = [], enItems = [];
  for (const s of samples) {
    const it = byQ.get(`${s.paper_id}|${s.qid}`);
    if (!it) continue;
    koItems.push({ ...it, text: s.ko }); enItems.push({ ...it, text: s.en });
  }
  results.ko = await evaluate(koItems, "한국어 번역 질문(AI 번역, 검수 전)");
  results.koSameEn = await evaluate(enItems, "위와 같은 질문의 영어 원문");
}
writeFileSync(outFile, JSON.stringify(results, null, 1));
console.log(`\n저장: ${outFile}`);
