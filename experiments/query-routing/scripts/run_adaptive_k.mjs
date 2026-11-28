/**
 * Qasper JSONL(export_qasper.py 출력)로 후보 선택 전략을 비교한다.
 *
 *   node run_adaptive_k.mjs <data.jsonl> [--gold first|union] [--min-chars 50] [--cache cache_dir] [--max-q N]
 *
 * 임베딩은 제품과 같은 multilingual-e5-small q8(`query: `/`passage: ` 접두어)이며 extension/public/models/ 에
 * 모델이 있어야 한다. chunk는 제품과 같은 길이 규칙(MIN_SEARCHABLE_CHUNK_CHARS)으로 거른다.
 * 결과는 근거 개수별(1 / 2-3 / 4+)로 나눠 출력하고 results.json에도 쓴다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
import { adaptive, fixedK, relativeThreshold } from "./adaptive_k.mjs";

const args = process.argv.slice(2);
const file = args[0];
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
if (!file) {
  console.error("usage: node run_adaptive_k.mjs <data.jsonl> [--gold first|union] [--min-chars 50] [--cache dir] [--max-q N]");
  process.exit(1);
}
const goldMode = opt("gold", "first");
const minChars = Number(opt("min-chars", "50"));
const cacheDir = opt("cache", "cache");
const maxQ = Number(opt("max-q", "0")) || Infinity;
mkdirSync(cacheDir, { recursive: true });

env.allowRemoteModels = false;
env.localModelPath = new URL("../../../extension/public/models/", import.meta.url).pathname;
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
async function embed(texts, batch = 16) {
  const out = [];
  for (let i = 0; i < texts.length; i += batch) {
    const t = await extractor(texts.slice(i, i + batch), { pooling: "mean", normalize: true });
    out.push(...t.tolist());
  }
  return out;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (s) => s.replace(/\s+/g, " ").trim();

async function chunkVectors(paper, chunks) {
  const key = createHash("sha1").update(paper.paper_id + "|" + chunks.map((c) => c.chunk_id + c.text.length).join(",")).digest("hex");
  const path = `${cacheDir}/${key}.json`;
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  const vecs = await embed(chunks.map((c) => "passage: " + c.text));
  writeFileSync(path, JSON.stringify(vecs));
  return vecs;
}

const strategies = {
  "fixed-1": fixedK(1),
  "fixed-3": fixedK(3),
  "fixed-5 (현재)": fixedK(5),
  "fixed-7": fixedK(7),
  "fixed-9": fixedK(9),
  "fixed-10": fixedK(10),
  "fixed-12": fixedK(12),
  "fixed-15": fixedK(15),
  "relative-0.02": relativeThreshold(0.02),
  "relative-0.04": relativeThreshold(0.04),
  "adaptive-k b=0": adaptive({ buffer: 0 }),
  "adaptive-k b=2": adaptive({ buffer: 2 }),
  "adaptive-k b=5 (논문 기본)": adaptive({ buffer: 5 }),
};

const rows = []; // {strategy, goldSize, k, recall, precision, hit, chars}
const stats = { papers: 0, questions: 0, skippedNoGold: 0, goldDroppedByFilter: 0, goldTotal: 0 };
const papers = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

for (const paper of papers) {
  if (stats.questions >= maxQ) break;
  const kept = paper.chunks.filter((c) => norm(c.text).length >= minChars);
  if (kept.length < 2) continue;
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  const vecs = await chunkVectors(paper, kept);
  stats.papers++;

  for (const q of paper.questions) {
    if (stats.questions >= maxQ) break;
    const usable = q.annotations.filter((a) => !a.unanswerable && a.evidence_ids.length > 0);
    if (usable.length === 0) { stats.skippedNoGold++; continue; }
    const goldAll = goldMode === "union" ? [...new Set(usable.flatMap((a) => a.evidence_ids))] : usable[0].evidence_ids;
    const gold = goldAll.filter((id) => keptIds.has(id));
    stats.goldTotal += goldAll.length;
    stats.goldDroppedByFilter += goldAll.length - gold.length;
    if (gold.length === 0) { stats.skippedNoGold++; continue; }
    stats.questions++;

    const [qv] = await embed(["query: " + q.question]);
    const ranked = kept.map((c, i) => ({ id: c.chunk_id, len: c.text.length, s: dot(qv, vecs[i]) })).sort((a, b) => b.s - a.s);
    const scores = ranked.map((r) => r.s);
    const goldSet = new Set(gold);
    const bucket = gold.length === 1 ? "1" : gold.length <= 3 ? "2-3" : "4+";
    for (const [name, pick] of Object.entries(strategies)) {
      const k = pick(scores);
      const sel = ranked.slice(0, k);
      const found = sel.filter((r) => goldSet.has(r.id)).length;
      rows.push({ strategy: name, bucket, k, recall: found / gold.length, precision: found / k, hit: found > 0 ? 1 : 0, chars: sel.reduce((s, r) => s + r.len, 0) });
    }
  }
}

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
function table(filter, title) {
  console.log(`\n${title}`);
  const out = [];
  for (const name of Object.keys(strategies)) {
    const r = rows.filter((x) => x.strategy === name && filter(x));
    if (!r.length) continue;
    out.push({ 전략: name, n: r.length, "평균 k": +mean(r.map((x) => x.k)).toFixed(2), "k 표준편차": +Math.sqrt(mean(r.map((x) => (x.k - mean(r.map((y) => y.k))) ** 2))).toFixed(2), recall: +mean(r.map((x) => x.recall)).toFixed(3), precision: +mean(r.map((x) => x.precision)).toFixed(3), "hit(≥1)": +mean(r.map((x) => x.hit)).toFixed(3), "전송 글자(천)": +(mean(r.map((x) => x.chars)) / 1000).toFixed(2) });
  }
  console.table(out);
  return out;
}
console.log(JSON.stringify({ ...stats, goldMode, minChars }, null, 1));
const result = { config: { file, goldMode, minChars }, stats, overall: table(() => true, "전체") };
result.byBucket = {};
for (const b of ["1", "2-3", "4+"]) result.byBucket[b] = table((x) => x.bucket === b, `근거 chunk 수 = ${b}`);
writeFileSync(`results_${goldMode}.json`, JSON.stringify(result, null, 1));
