/**
 * 임베딩 batch 크기가 검색 순위와 hit에 주는 영향 측정 (E3 하네스 vs 제품 Worker의 batch 차이 확인용).
 *   node scripts/batch_check.mjs [--sizes 1,8,16]
 *
 * 각 batch 크기마다 chunk("passage: " + 본문, 50자 미만 제외)를 논문 순서·문단 순서대로 해당 크기로 묶어 임베딩한다
 * (제품은 논문 단위로 batch 8). 공유 임베딩 캐시(.work/emb_cache.json)는 읽지도 쓰지도 않고
 * 크기별 결과를 .work/batch_<크기>.json에 따로 저장한다. 질문은 한 개씩 임베딩하며 모든 크기에서 같은 벡터를 쓴다.
 * 비교: 벡터(크기 1 기준) 차이, 문항별 B 상위 5개의 집합·순서 일치, hit 문항 수(A·B).
 * 탐색적 진단이며 설계 선택(batch 크기 고르기)에 쓰지 않는다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const sizes = (args.includes("--sizes") ? args[args.indexOf("--sizes") + 1] : "1,8,16").split(",").map(Number);
const K = 5, MIN_CHARS = 50;
mkdirSync(here(".work"), { recursive: true });

const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const parsedDir = common(".work/parsed");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const chunks = [];
for (const key of Object.keys(papers).sort()) {
  for (const p of papers[key].sections.flatMap((s) => s.paragraphs)) if (len(p.text) >= MIN_CHARS) chunks.push({ paper: key, id: p.chunkId, text: "passage: " + p.text });
}

env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../../../extension/public/models/", import.meta.url));
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });

const qFile = common("data/questions_draft3.json");
const Qs = JSON.parse(readFileSync(qFile, "utf8")).questions.filter((q) => q.track !== "skip");
const qvPath = here(".work/batch_queries.json");
let qvecs;
if (existsSync(qvPath)) qvecs = JSON.parse(readFileSync(qvPath, "utf8"));
else {
  qvecs = [];
  for (const q of Qs) qvecs.push((await extractor(["query: " + q.question], { pooling: "mean", normalize: true })).tolist()[0]);
  writeFileSync(qvPath, JSON.stringify(qvecs));
}

async function vectorsFor(size) {
  const path = here(`.work/batch_${size}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  const t0 = Date.now();
  const out = new Array(chunks.length);
  // 논문 단위로 나눠 그 안에서 size개씩 묶는다(제품과 같은 방식).
  let start = 0;
  while (start < chunks.length) {
    let end = start;
    while (end < chunks.length && chunks[end].paper === chunks[start].paper) end++;
    for (let i = start; i < end; i += size) {
      const j = Math.min(i + size, end);
      const vs = (await extractor(chunks.slice(i, j).map((c) => c.text), { pooling: "mean", normalize: true })).tolist();
      vs.forEach((v, k) => { out[i + k] = v; });
    }
    start = end;
  }
  writeFileSync(path, JSON.stringify(out));
  console.error(`batch ${size}: ${chunks.length} chunks, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  return out;
}

const vecs = {};
for (const s of sizes) vecs[s] = await vectorsFor(s);

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const citedCore = (cur) => {
  const out = [];
  for (const r of Object.values(papers[cur].references)) {
    const hit = corpus.papers.find((c) => c.role === "core" && c.key !== cur && (r.arxivId === c.arxivId || norm(r.title ?? "").startsWith(c.titlePrefix)));
    if (hit && !out.includes(hit.key)) out.push(hit.key);
  }
  return out;
};
const distractors = corpus.papers.filter((p) => p.role === "distractor").map((p) => p.key);
const trailOf = (cur, d) => new Set(d === "D0" ? [cur, ...citedCore(cur)] : [cur, ...citedCore(cur), ...distractors]);

function search(size) {
  const res = [];
  Qs.forEach((q, qi) => {
    const scored = chunks.map((c, ci) => ({ key: c.paper + ":" + c.id, paper: c.paper, s: dot(qvecs[qi], vecs[size][ci]) }));
    for (const d of ["D0", "D3"]) {
      if (q.trail === "D3" && d === "D0") continue;
      const top = (set) => scored.filter((p) => set.has(p.paper)).sort((a, b) => b.s - a.s).slice(0, K).map((p) => p.key);
      const groups = q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
      const hit = (t) => groups.length === 0 ? null : groups.every((gr) => gr.some((g) => t.includes(g.paper + ":" + g.chunkId)));
      const A = top(new Set([q.current])), B = top(trailOf(q.current, d));
      res.push({ id: q.id, stratum: q.stratum, trail: d, A, B, hitA: hit(A), hitB: hit(B) });
    }
  });
  return res;
}
const base = Math.min(...sizes);
const R = Object.fromEntries(sizes.map((s) => [s, search(s)]));

console.log(`chunk ${chunks.length}개, 문항 ${Qs.length}개, 기준 batch=${base}`);
console.log("\n[벡터 차이] 기준 대비 (chunk별 최대 절대 차이의 최댓값 / 코사인 1−cos 의 최댓값·평균)");
for (const s of sizes.filter((x) => x !== base)) {
  let mx = 0, mc = 0, sc = 0;
  chunks.forEach((_, i) => {
    let d = 0; for (let k = 0; k < vecs[s][i].length; k++) d = Math.max(d, Math.abs(vecs[s][i][k] - vecs[base][i][k]));
    mx = Math.max(mx, d);
    const c = 1 - dot(vecs[s][i], vecs[base][i]); mc = Math.max(mc, c); sc += c;
  });
  console.log(`batch ${s} vs ${base}: 최대 절대차 ${mx.toFixed(4)} | 1−cos 최대 ${mc.toExponential(2)}, 평균 ${(sc / chunks.length).toExponential(2)}`);
}
console.log("\n[B 상위 5개 일치] 기준과 비교한 문항 수 (집합 같음 / 순서까지 같음) / 전체");
for (const s of sizes.filter((x) => x !== base)) {
  const rows = R[s]; let setEq = 0, ordEq = 0;
  rows.forEach((r, i) => {
    const b = R[base][i].B;
    if ([...r.B].sort().join() === [...b].sort().join()) setEq++;
    if (r.B.join() === b.join()) ordEq++;
  });
  console.log(`batch ${s} vs ${base}: ${setEq} / ${ordEq} / ${rows.length}`);
}
console.log("\n[hit 문항 수] 층 Trail | " + sizes.map((s) => `batch${s} A/B`).join(" | "));
for (const d of ["D0", "D3"]) for (const st of ["S1", "S2a", "S2b", "S3", "S4"]) {
  const idx = R[base].map((r, i) => (r.trail === d && r.stratum === st ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) continue;
  console.log(st.padEnd(4), d, `n=${idx.length} | ` + sizes.map((s) => `${idx.filter((i) => R[s][i].hitA).length}/${idx.filter((i) => R[s][i].hitB).length}`).join(" | "));
}
console.log("\n[B hit이 기준과 달라진 문항]");
for (const s of sizes.filter((x) => x !== base)) {
  const diff = R[s].filter((r, i) => r.hitB !== R[base][i].hitB).map((r) => `${r.id}(${r.trail}) ${R[base].find((x) => x.id === r.id && x.trail === r.trail).hitB}→${r.hitB}`);
  console.log(`batch ${s}:`, diff.length ? diff.join(", ") : "없음");
}
