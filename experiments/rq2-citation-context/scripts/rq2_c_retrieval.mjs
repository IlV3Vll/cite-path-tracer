/**
 * RQ2 조건 C의 검색: 인용 대상 논문 안에서 질문 원문으로 제품 searchTrail(브라우저 WASM, 제품 Worker·batch 1)을 호출해
 * 상위 k개를 얻고, 인용 대상 Gold chunk가 들어왔는지 기록한다. LLM 호출 없음.
 *   cd extension && npx vite build -c ../experiments/common/scripts/bench_browser/vite.bench.config.js   (.work/bench_dist가 없을 때)
 *   PUPPETEER_DIR=/tmp/pptr node scripts/rq2_c_retrieval.mjs [--k 5]
 *   --mode plan --plans <eval_planner.py plans 출력 jsonl> [--last-only]: 계획기 계획을 제품 searchTrailByPlan으로 적용(인용 대상 논문 한 편 범위, C' 후보 2의 실제 분해)
 * 질의(--mode): orig=질문 원문(기본), ctx=인용 맥락 문장, qctx=질문+맥락, tctx=인용 대상 제목+맥락(C'' Q, RQ2_C2_PROTOCOL.md), hind=요점 중 태그 b 텍스트(사후 정보 상한, 실현 불가). 출력은 orig만 .work/rq2_c_results.json, 나머지는 _ctx/_qctx 접미사.
 * 출력: .work/rq2_c_results.json  { meta, rows: [{ id, cited, top, hitAll, hitAny, found, total }] }
 * hitAll(주 정의, 사용자 승인): 인용 대상 Gold chunk가 모두 상위 k 안. hitAny와 found/total은 부분 hit 기록용.
 * 검색 방식: 인용 대상 논문 한 편만 Trail로 준 searchTrail(질문 원문, 계획기 off). product_browser.mjs와 같은 서버·번들을 쓴다.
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
const K = Number(opt("k", 5));
const OUT = opt("out", null); // 진단용: 기본 출력 파일을 덮어쓰지 않도록 다른 경로를 줄 수 있다(예: --k 500 --out .work/rq2_c_rank_ctx.json)
const MODE = opt("mode", "orig"); // orig: 질문 원문 / ctx: 현재 논문 인용 chunk의 인용 맥락 문장(rq2_c_context.py) / qctx: 질문 + 맥락
if (!["orig", "ctx", "qctx", "sub1", "sub2", "tctx", "hind", "plan"].includes(MODE)) throw new Error(`--mode: ${MODE}`);

const parsedDir = common(".work/parsed");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = true;
const Qs = JSON.parse(readFileSync(here("data/rq2_questions.json"), "utf8")).questions;
// product_main.ts의 runProduct는 A(현재 논문만)와 trails를 검색한다. current=인용 대상, trails.C=[인용 대상]으로 준다.
const CTX = ["ctx", "qctx", "tctx"].includes(MODE) ? JSON.parse(readFileSync(here(".work/rq2_c_context.json"), "utf8")) : {};
const SUB = ["sub1", "sub2", "tctx"].includes(MODE) ? JSON.parse(readFileSync(here("data/rq2_c_subqueries.json"), "utf8")) : {}; // C' 후보 2(rq2_c_subqueries.py, 사전 등록): sub1=인용 대상 쪽 마지막 절, sub2=제목+마지막 절
const queryOf = (q) => (MODE === "orig" ? q.question : MODE === "ctx" ? CTX[q.id].query : MODE === "sub1" ? SUB[q.id].s1 : MODE === "sub2" ? SUB[q.id].s2 : MODE === "tctx" ? `${SUB[q.id].title} ${CTX[q.id].query}` : MODE === "hind" ? q.points.filter((p) => p.tag === "b").map((p) => p.text).join(" ") : `${q.question} ${CTX[q.id].query}`);
const PLANS = opt("plans", null); // --mode plan --plans <eval_planner.py plans 출력 jsonl>: 키는 "R01.1"처럼 문항.반복
let items;
if (MODE === "plan") {
  const rowsIn = readFileSync(PLANS, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  items = rowsIn.filter((r) => r.plan && r.plan.action === "retrieve").map((r) => {
    const q = Qs.find((x) => x.id === r.key.split(".")[0]);
    // --last-only: 질의가 여럿이면 마지막 질의만 쓴다(마지막이 인용 대상 쪽이라는 가정의 보조 확인, 사전 등록한 보조 분석). 기본은 제품처럼 질의 전부를 교대 병합
    const plan = args.includes("--last-only") ? { ...r.plan, queries: r.plan.queries.slice(-1).map((x) => ({ ...x, k: 5 })) } : r.plan;
    return { id: r.key, question: "", current: q.cited, trails: { C: [q.cited] }, plan };
  });
} else items = Qs.map((q) => ({ id: q.id, question: queryOf(q), current: q.cited, trails: { C: [q.cited] } }));
const planJson = JSON.stringify({ papers: Object.keys(papers), items, k: K });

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

const rows = result.rows.map((r) => {
  const q = Qs.find((x) => x.id === r.id.split(".")[0]);
  const top = r.B.C.slice(0, K); // plan 모드: K=5로 자르면 근거 예산이 C와 같다(전체 병합 결과는 full)
  const want = q.gold_cited.map((c) => `${q.cited}:${c}`);
  const found = want.filter((w) => top.includes(w)).length;
  return { id: r.id, cited: q.cited, top, gold: want, found, total: want.length, hitAll: found === want.length, hitAny: found > 0, ...(MODE === "plan" ? { full: r.B.C, perQuery: r.perQuery, foundFull: want.filter((w) => r.B.C.includes(w)).length } : {}) };
});
writeFileSync(here(OUT ?? (MODE === "orig" ? ".work/rq2_c_results.json" : `.work/rq2_c_results_${MODE}.json`)), JSON.stringify({ meta: { mode: MODE, k: K, totalMs: result.totalMs, crossOriginIsolated: result.crossOriginIsolated, hardwareConcurrency: result.hardwareConcurrency, note: "인용 대상 논문 한 편만 Trail로 준 제품 searchTrail" }, rows }, null, 1));
console.log(`C 검색 mode=${MODE} (제품 searchTrail, WASM, k=${K}) crossOriginIsolated=${result.crossOriginIsolated} 코어=${result.hardwareConcurrency} ${(result.totalMs / 1000).toFixed(0)}s`);
for (const r of rows) console.log(r.id.padEnd(4), r.cited.padEnd(5), `Gold ${r.found}/${r.total}`, r.hitAll ? "전부" : r.hitAny ? "일부" : "없음");
console.log(`\n전부 ${rows.filter((r) => r.hitAll).length}/${rows.length}, 일부(1개 이상) ${rows.filter((r) => r.hitAny).length}/${rows.length}`);
