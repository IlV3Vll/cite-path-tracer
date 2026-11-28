/**
 * 제품의 searchTrail을 헤드리스 Chrome(WASM, 제품 Worker·batch 정책)에서 그대로 호출해 A·B 검색 결과를 얻고,
 * Node 하네스(batch_<크기>.json 벡터)와 상위 5개·hit을 대조한다.
 *   cd extension && npx vite build -c ../experiments/common/scripts/bench_browser/vite.bench.config.js
 *   PUPPETEER_DIR=/tmp/pptr node scripts/product_browser.mjs [--node-batch 1]
 * 결과: .work/product_results.json
 * 조건: A = 현재 논문만, B = Trail 전체(D0: 현재 논문 + 코어 안에서 인용한 논문, D3: + 방해 3편), k=5, 계획기 off.
 */
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const nodeBatch = Number(opt("node-batch", 1));

const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const parsedDir = common(".work/parsed");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const citedCore = (cur) => {
  const out = [];
  for (const r of Object.values(papers[cur].references)) {
    const hit = corpus.papers.find((c) => c.role === "core" && c.key !== cur && (r.arxivId === c.arxivId || norm(r.title ?? "").startsWith(c.titlePrefix)));
    if (hit && !out.includes(hit.key)) out.push(hit.key);
  }
  return out;
};
const distractors = corpus.papers.filter((p) => p.role === "distractor").map((p) => p.key);
const Qs = JSON.parse(readFileSync(common("data/questions_draft3.json"), "utf8")).questions.filter((q) => q.track !== "skip");
const items = Qs.map((q) => {
  const d0 = [q.current, ...citedCore(q.current)];
  const trails = q.trail === "D3" ? { D3: [...d0, ...distractors] } : { D0: d0, D3: [...d0, ...distractors] };
  return { id: q.id, question: q.question, current: q.current, trails };
});
const planJson = JSON.stringify({ papers: Object.keys(papers), items });

const dist = common(".work/bench_dist");
const models = here("../../extension/public/models");
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store" };
  if (url === "/plan.json") { res.writeHead(200, { ...headers, "Content-Type": "application/json" }); return res.end(planJson); }
  const base = url.startsWith("/models/") ? models : url.startsWith("/parsed/") ? parsedDir : dist;
  const rel = url.startsWith("/models/") ? url.slice(8) : url.startsWith("/parsed/") ? url.slice(8) : url === "/" ? "product.html" : url;
  const file = join(base, rel);
  if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, headers); return res.end("nf"); }
  res.writeHead(200, { ...headers, "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const puppeteer = createRequire(join(process.env.PUPPETEER_DIR ?? process.cwd(), "x.js"))("puppeteer-core");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"], protocolTimeout: 3_600_000 });
const page = await browser.newPage();
page.on("console", (m) => { if (!/favicon|Failed to load resource/.test(m.text())) console.error("[page]", m.text()); });
page.on("pageerror", (e) => console.error("[pageerror]", e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/product.html`, { waitUntil: "load" });
const result = await page.evaluate(() => window.runProduct());
await browser.close(); server.close();

// ---- hit 계산(baseline.mjs와 같은 규칙)과 Node 하네스 대조
const hitOf = (q, top) => {
  const groups = q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
  return groups.length === 0 ? null : groups.every((gr) => gr.some((g) => top.includes(g.paper + ":" + g.chunkId)));
};
const rows = [];
for (const r of result.rows) {
  const q = Qs.find((x) => x.id === r.id);
  for (const d of Object.keys(r.B)) rows.push({ id: r.id, stratum: q.stratum, trail: d, A: r.A, B: r.B[d], hitA: hitOf(q, r.A), hitB: hitOf(q, r.B[d]) });
}
// Node 하네스(같은 batch 크기의 벡터, 질문은 한 개씩): batch_check와 같은 pool·점수
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const chunks = [];
for (const key of Object.keys(papers).sort()) for (const p of papers[key].sections.flatMap((s) => s.paragraphs)) if (len(p.text) >= 50) chunks.push({ paper: key, key: key + ":" + p.chunkId });
const nvec = JSON.parse(readFileSync(here(`.work/batch_${nodeBatch}.json`), "utf8"));
const qv = JSON.parse(readFileSync(here(".work/batch_queries.json"), "utf8"));
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const nodeTop = (qi, set) => chunks.map((c, ci) => ({ key: c.key, paper: c.paper, s: dot(qv[qi], nvec[ci]) })).filter((p) => set.has(p.paper)).sort((a, b) => b.s - a.s).slice(0, 5).map((p) => p.key);
let aSet = 0, aOrd = 0, bSet = 0, bOrd = 0, hitDiffA = 0, hitDiffB = 0, nA = 0, nB = 0;
const diffs = [];
for (const r of rows) {
  const qi = Qs.findIndex((x) => x.id === r.id); const q = Qs[qi];
  const it = items.find((x) => x.id === r.id);
  const nb = nodeTop(qi, new Set(it.trails[r.trail])), na = nodeTop(qi, new Set([q.current]));
  nB++; if ([...nb].sort().join() === [...r.B].sort().join()) bSet++; if (nb.join() === r.B.join()) bOrd++;
  if (hitOf(q, nb) !== r.hitB) { hitDiffB++; diffs.push(`${r.id}(${r.trail}) B Node ${hitOf(q, nb)}→제품 ${r.hitB}`); }
  if (r.trail === "D0" || q.trail === "D3") { nA++; if ([...na].sort().join() === [...r.A].sort().join()) aSet++; if (na.join() === r.A.join()) aOrd++; if (hitOf(q, na) !== r.hitA) { hitDiffA++; diffs.push(`${r.id}(${r.trail}) A Node ${hitOf(q, na)}→제품 ${r.hitA}`); } }
}
writeFileSync(here(".work/product_results.json"), JSON.stringify({ meta: { crossOriginIsolated: result.crossOriginIsolated, hardwareConcurrency: result.hardwareConcurrency, totalMs: result.totalMs, nodeBatch }, rows }, null, 1));
console.log(`제품 searchTrail(브라우저 WASM, batch 1) | crossOriginIsolated=${result.crossOriginIsolated} 코어=${result.hardwareConcurrency} | 전체 ${(result.totalMs / 1000).toFixed(0)}s`);
console.log("\n[hit 문항 수] 층 Trail n | A / B");
for (const d of ["D0", "D3"]) for (const st of ["S1", "S2a", "S2b", "S3", "S4"]) {
  const rs = rows.filter((r) => r.trail === d && r.stratum === st); if (!rs.length) continue;
  console.log(st.padEnd(4), d, "n=" + rs.length, "|", rs.filter((r) => r.hitA).length, "/", rs.filter((r) => r.hitB).length);
}
console.log(`\n[Node(batch ${nodeBatch} 벡터) 대 제품] B 상위 5개 집합 일치 ${bSet}/${nB}, 순서까지 ${bOrd}/${nB}, hit 다른 문항 ${hitDiffB}`);
console.log(`[Node 대 제품] A 상위 5개 집합 일치 ${aSet}/${nA}, 순서까지 ${aOrd}/${nA}, hit 다른 문항 ${hitDiffA}`);
console.log("hit이 다른 문항:", diffs.length ? diffs.join(", ") : "없음");
