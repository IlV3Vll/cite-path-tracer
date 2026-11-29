/**
 * RQ2 C'' 검증(Q): 논문 제목을 질의 앞에 붙이면 한 논문 안 chunk 검색의 Recall이 오르는가. 사전 등록: experiments/rq2-citation-context/RQ2_C2_PROTOCOL.md
 *
 *   node run_title_query.mjs qasper_validation_50.jsonl [--cache cache_qasper] [--out results_title_query.json]
 *
 * 기준 질의 = 질문 문장, 처리 질의 = `{제목} {질문 문장}`. 풀은 한 논문의 chunk(주 설정은 초록 chunk를 풀에 추가, Gold 아님).
 * Gold=first(주)와 union(보조), 초록 있음(주)과 없음(보조)을 모두 계산한다. 차이의 95% 구간은 논문 단위 클러스터 부트스트랩(10,000회, seed 20261122)이다.
 * LLM 호출 없음. 제품 WASM이 아니라 node transformers.js(query-routing 이전 실험과 같은 경로).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
import { keptChunks, passageText, questionsWithGold } from "./qasper_eval_common.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const dataFile = args[0];
if (!dataFile) { console.error("usage: node run_title_query.mjs <qasper.jsonl> [--cache dir] [--out file]"); process.exit(1); }
const cacheDir = opt("cache", "cache_qasper");
const outFile = opt("out", "results_title_query.json");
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
// run_retrieval_variants.mjs·run_planned.mjs와 같은 캐시 키(본문만 임베딩)
async function chunkVectors(paper, chunks) {
  const key = createHash("sha1").update(paper.paper_id + "|" + chunks.map((c) => c.chunk_id + c.text.length).join(",")).digest("hex");
  const path = `${cacheDir}/${key}.json`;
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  const vecs = await embed(chunks.map((c) => passageText(c, false)));
  writeFileSync(path, JSON.stringify(vecs));
  return vecs;
}

const papers = readFileSync(dataFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

/** 한 질문의 순위 지표. ranked: 점수 내림차순 [{i}], gold: 풀 안 인덱스 Set. */
function metrics(ranked, gold, absIdx) {
  const pos = ranked.map((r) => r.i);
  const rankOf = [...gold].map((g) => pos.indexOf(g) + 1);
  const recallAt = (k) => rankOf.filter((r) => r <= k).length / gold.size;
  return {
    r5: recallAt(5), r10: recallAt(10), mrr: 1 / Math.min(...rankOf), hit5: rankOf.some((r) => r <= 5) ? 1 : 0,
    abs5: absIdx >= 0 ? (pos.slice(0, 5).includes(absIdx) ? 1 : 0) : 0,
  };
}

// 질문별 결과 수집: items[mode][setup] = [{paper_id, qid, base:{...}, treat:{...}}]
const results = { first: { withAbs: [], noAbs: [] }, union: { withAbs: [], noAbs: [] } };
let nPapers = 0;
for (const paper of papers) {
  const kept = keptChunks(paper);
  if (kept.length < 2) continue;
  nPapers++;
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  const vecs = await chunkVectors(paper, kept);
  const [absVec] = await embed(["passage: " + paper.abstract]);
  const titled = (t) => `${paper.title.trim()} ${t}`;
  for (const goldMode of ["first", "union"]) {
    for (const q of questionsWithGold(paper, keptIds, goldMode)) {
      const gold = new Set([...q.gold].map((id) => kept.findIndex((c) => c.chunk_id === id)));
      const [qb, qt] = await embed(["query: " + q.text, "query: " + titled(q.text)]);
      for (const [setup, withAbs] of [["withAbs", true], ["noAbs", false]]) {
        const poolVecs = withAbs ? [...vecs, absVec] : vecs;
        const absIdx = withAbs ? vecs.length : -1;
        const rank = (qv) => poolVecs.map((v, i) => ({ i, s: dot(qv, v) })).sort((a, b) => b.s - a.s);
        results[goldMode][setup].push({ paper_id: paper.paper_id, qid: q.qid, poolSize: poolVecs.length, gold: gold.size, base: metrics(rank(qb), gold, absIdx), treat: metrics(rank(qt), gold, absIdx) });
      }
    }
  }
}

// --- 통계 ---
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))]; };
function clusterBoot(rows, key, B = 10000, seed = 20261122) {
  const byPaper = new Map();
  for (const r of rows) { const d = r.treat[key] - r.base[key]; const e = byPaper.get(r.paper_id) ?? { s: 0, n: 0 }; e.s += d; e.n++; byPaper.set(r.paper_id, e); }
  const ps = [...byPaper.values()]; const rand = rng(seed); const out = [];
  for (let b = 0; b < B; b++) { let s = 0, n = 0; for (let i = 0; i < ps.length; i++) { const p = ps[Math.floor(rand() * ps.length)]; s += p.s; n += p.n; } out.push(s / n); }
  return [q(out, 0.025), q(out, 0.975)];
}
function questionBoot(rows, key, B = 10000, seed = 20261123) {
  const d = rows.map((r) => r.treat[key] - r.base[key]); const rand = rng(seed); const out = [];
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rand() * d.length)]; out.push(s / d.length); }
  return [q(out, 0.025), q(out, 0.975)];
}
const f = (x) => (Number.isFinite(x) ? x.toFixed(3) : "-");
const summary = {};
for (const goldMode of ["first", "union"]) for (const setup of ["withAbs", "noAbs"]) {
  const rows = results[goldMode][setup];
  const table = {};
  for (const key of ["r5", "r10", "mrr", "hit5"]) {
    const base = mean(rows.map((r) => r.base[key])), treat = mean(rows.map((r) => r.treat[key]));
    const [cl, ch] = clusterBoot(rows, key), [ql, qh] = questionBoot(rows, key);
    table[key] = { base: +f(base), treat: +f(treat), diff: +f(treat - base), clusterCI: [+f(cl), +f(ch)], questionCI: [+f(ql), +f(qh)] };
  }
  const abs = { base: mean(rows.map((r) => r.base.abs5)), treat: mean(rows.map((r) => r.treat.abs5)) };
  summary[`${goldMode}/${setup}`] = { questions: rows.length, papers: new Set(rows.map((r) => r.paper_id)).size, meanPool: +mean(rows.map((r) => r.poolSize)).toFixed(1), table, abstractInTop5: { base: +f(abs.base), treat: +f(abs.treat) } };
  console.log(`\n== Gold=${goldMode}, ${setup === "withAbs" ? "초록 chunk 포함(주)" : "초록 없음(보조)"} — 질문 ${rows.length}, 논문 ${summary[`${goldMode}/${setup}`].papers}, 평균 풀 ${summary[`${goldMode}/${setup}`].meanPool} ==`);
  console.table(Object.entries(table).map(([k, v]) => ({ 지표: k, 기준: v.base, 처리Q: v.treat, 차이: v.diff, "논문단위95%": `[${v.clusterCI}]`, "질문단위95%": `[${v.questionCI}]` })));
  if (setup === "withAbs") console.log(`상위 5 안에 초록 chunk가 든 질문 비율: 기준 ${f(abs.base)} → 처리 ${f(abs.treat)}`);
}
writeFileSync(outFile, JSON.stringify({ nPapers, summary, results }, null, 1));
console.log(`\n저장: ${outFile}`);
