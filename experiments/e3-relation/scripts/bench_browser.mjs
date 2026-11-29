/**
 * 브라우저(WASM, 제품 embedWorker.ts 그대로) 임베딩 batch 크기별 속도와 벡터 측정.
 *   cd extension && npx vite build -c ../experiments/common/scripts/bench_browser/vite.bench.config.js
 *   PUPPETEER_DIR=/tmp/pptr node scripts/bench_browser.mjs [--papers SC,ZSR] [--sizes 1,8,16,1]
 * 헤드리스 Chrome에서 COOP/COEP 헤더를 단 로컬 서버로 연다(확장 페이지와 같은 crossOriginIsolated 조건).
 * 대상 chunk는 batch_check.mjs와 같은 규칙(50자 이상, 논문 키 정렬 순서)에서 고른 논문의 것이다.
 * Node 벡터(.work/batch_1.json, batch_8.json)가 있으면 같은 chunk의 브라우저 벡터와 비교한다.
 */
import http from "node:http";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const wantPapers = opt("papers", "SC,ZSR").split(",");
const sizes = opt("sizes", "1,8,16,1").split(",").map(Number);

const parsedDir = common(".work/parsed");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const all = [];
for (const key of Object.keys(papers).sort()) for (const p of papers[key].sections.flatMap((s) => s.paragraphs)) if (len(p.text) >= 50) all.push({ paper: key, text: "passage: " + p.text });
const chunks = all.map((c, gi) => ({ ...c, gi })).filter((c) => wantPapers.includes(c.paper));
const chunksJson = JSON.stringify(chunks);

const dist = common(".work/bench_dist");
const models = here("../../extension/public/models");
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".onnx": "application/octet-stream" };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store" };
  if (url === "/chunks.json") { res.writeHead(200, { ...headers, "Content-Type": "application/json" }); return res.end(chunksJson); }
  const file = url.startsWith("/models/") ? join(models, url.slice("/models/".length)) : join(dist, url === "/" ? "index.html" : url);
  if (!file.startsWith(url.startsWith("/models/") ? models : dist) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, headers); return res.end("not found"); }
  res.writeHead(200, { ...headers, "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const puppeteer = createRequire(join(process.env.PUPPETEER_DIR ?? process.cwd(), "x.js"))("puppeteer-core");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"], protocolTimeout: 3_600_000 });
browser.on("targetcreated", async (t) => {
  if (t.type() !== "worker") return;
  try {
    const cdp = await t.createCDPSession(); await cdp.send("Runtime.enable");
    cdp.on("Runtime.consoleAPICalled", (e) => console.error("[worker]", e.type, e.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300)));
    cdp.on("Runtime.exceptionThrown", (e) => console.error("[worker-exc]", (e.exceptionDetails.exception?.description ?? e.exceptionDetails.text).slice(0, 400)));
  } catch (e) { console.error("worker attach 실패", e.message); }
});
const page = await browser.newPage();
page.on("console", (m) => console.error("[page]", m.text()));
page.on("response", (r) => { if (r.status() >= 400) console.error("[http]", r.status(), r.url()); });
page.on("pageerror", (e) => console.error("[pageerror]", e.message));
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
const result = await page.evaluate((s) => window.runBench(s), sizes);
await browser.close(); server.close();

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
console.log(`crossOriginIsolated=${result.crossOriginIsolated} hardwareConcurrency=${result.hardwareConcurrency} | chunk ${result.chunks}개(${wantPapers.join("+")}) | 모델 로드 ${(result.loadMs / 1000).toFixed(1)}s`);
console.log("\n[속도] batch | 전체(s) | chunk당(ms)");
for (const r of result.runs) console.log(`${String(r.size).padStart(5)} | ${(r.ms / 1000).toFixed(1).padStart(8)} | ${r.perChunkMs.toFixed(0).padStart(8)}`);
console.log("\n[브라우저 내 벡터 차이] 첫 실행(batch " + sizes[0] + ") 대비");
for (const d of result.diffs) console.log(`${d.run}: 최대 절대차 ${d.maxAbs.toFixed(4)} | 1−cos 최대 ${d.maxOneMinusCos.toExponential(2)}, 평균 ${d.meanOneMinusCos.toExponential(2)}`);
for (const nodeSize of [1, 8]) {
  const p = here(`.work/batch_${nodeSize}.json`);
  if (!existsSync(p)) continue;
  const node = JSON.parse(readFileSync(p, "utf8"));
  // 브라우저에서 batch nodeSize로 돌린 첫 실행이 있으면 그것과 비교한다(없으면 첫 실행과 비교).
  const idx = result.runs.findIndex((r) => r.size === nodeSize);
  if (idx !== 0) { console.log(`\n(Node batch ${nodeSize} 대 브라우저 batch ${nodeSize}: 브라우저 벡터를 첫 실행만 보관해 생략)`); continue; }
  let mc = 0, sc = 0;
  result.gi.forEach((g, i) => { const c = 1 - dot(node[g], result.firstRunVectors[i]); mc = Math.max(mc, c); sc += c; });
  console.log(`\n[Node 대 브라우저] 같은 batch ${nodeSize}: 1−cos 최대 ${mc.toExponential(2)}, 평균 ${(sc / result.gi.length).toExponential(2)}`);
}
