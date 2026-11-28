/**
 * E3 조건 C1(주)·C2(보조) 측정. 규칙과 파라미터는 DESIGN_DRAFT3.md §9에서 실행 전에 고정했다.
 *   node scripts/c1.mjs [--questions questions_draft3.json] [--parsed .work/parsed] [--out .work/c1_results.json]
 *
 * C1: 질문의 인용 키(`[N]`, `N번 문헌`, `Name et al. (YYYY)`)를 현재 논문의 참고문헌으로 해석해
 *     인용 문맥 chunk(a=2) + 인용 논문 chunk(b=2) + B 순위 채움(나머지)으로 k=5를 구성한다. 모호한 키는 무시, 해석 못 하면 B와 같다.
 * C2: 이웃 prior. 현재 논문과 현재 논문이 인용한 논문의 chunk 점수에 λ(=0.01, 민감도 0.005·0.02)를 더한 뒤 상위 5개.
 * 기준선 A / B / B+cur는 baseline.mjs와 같은 구현이다(같은 질의·pool·k=5·제외 기준).
 * 보고: 층별 hit 문항 수, B·B+cur 대비 쌍체 더 맞춘/덜 맞춘 문항 수와 정확 이항 부호 검정, 방해 chunk 유입, 구조적 확인, 키 해석 상태.
 * 문항 수가 작고(층당 6~12) 이 값들은 탐색적 기술 통계다. 제품 성능 주장이 아니다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const qFile = opt("questions", common("data/questions_draft3.json"));
const parsedDir = opt("parsed", common(".work/parsed"));
const outFile = opt("out", here(".work/c1_results.json"));
const K = 5, CUR_RESERVE = 2, MIN_CHARS = 50;
const SLOT_A = 2, SLOT_B = 2; // C1 (사전 고정)
const LAMBDAS = [0.01, 0.005, 0.02]; // C2 (사전 고정; 0.01이 주 결과)
mkdirSync(here(".work"), { recursive: true });

const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const meta = Object.fromEntries(corpus.papers.map((p) => [p.key, p]));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const missing = corpus.papers.filter((p) => !papers[p.key]).map((p) => p.key);
if (missing.length) { console.error("파싱 결과가 없는 논문:", missing.join(", ")); process.exit(1); }

// ----- 임베딩(baseline.mjs와 같은 캐시)
env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../../../extension/public/models/", import.meta.url));
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const cachePath = here(process.env.E3_EMB_CACHE ?? ".work/emb_cache.json");
const PRODUCT_BATCH = !!process.env.E3_EMB_CACHE; // 제품 batch(8, 논문 단위)로 미리 만든 캐시만 쓴다. 없는 passage는 새로 계산하지 않고 오류로 멈춘다.
const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
const h = (s) => createHash("sha1").update(s).digest("hex");
async function embed(texts) {
  const need = [...new Set(texts.filter((t) => !cache[h(t)]))];
  if (PRODUCT_BATCH && need.some((t) => t.startsWith("passage: "))) throw new Error("제품 batch 캐시에 없는 passage 벡터가 있다(batch_check.mjs로 .work/batch_8.json을 만든 뒤 make_b8_cache.mjs 실행)");
  for (let i = 0; i < need.length; i += 16) {
    const vs = (await extractor(need.slice(i, i + 16), { pooling: "mean", normalize: true })).tolist();
    vs.forEach((v, j) => { cache[h(need[i + j])] = v.map((x) => +x.toFixed(6)); });
  }
  return texts.map((t) => cache[h(t)]);
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const pool = [];
for (const [key, d] of Object.entries(papers)) {
  const cs = d.sections.flatMap((s) => s.paragraphs).filter((p) => len(p.text) >= MIN_CHARS);
  const vecs = await embed(cs.map((c) => "passage: " + c.text));
  cs.forEach((c, i) => pool.push({ paper: key, id: c.chunkId, vec: vecs[i] }));
}
writeFileSync(cachePath, JSON.stringify(cache)); // chunk 벡터만 저장한다. 질의 벡터는 캐시에 넣지 않는다.
const qAll = JSON.parse(readFileSync(qFile, "utf8")).questions;
const Qs = qAll.filter((q) => q.track !== "skip");
// 질의는 제품처럼 하나씩 임베딩하고 캐시를 거치지 않는다(배치 패딩은 벡터를 최대 0.014 바꾼다, KI-27).
// 처음에는 질의를 배치로 만들어 캐시에 저장했다가 B가 baseline과 달라지는 것을 보고 바로잡았다(캐시에 섞인 질의 벡터도 지웠다).
const qvecs = [];
for (const q of Qs) qvecs.push((await extractor(["query: " + q.question], { pooling: "mean", normalize: true })).tolist()[0]);

// ----- Trail 구성(baseline.mjs와 같다)
function citedCore(cur) {
  const out = [];
  for (const r of Object.values(papers[cur].references)) {
    const hit = corpus.papers.find((c) => c.role === "core" && c.key !== cur && (r.arxivId === c.arxivId || norm(r.title ?? "").startsWith(c.titlePrefix)));
    if (hit && !out.includes(hit.key)) out.push(hit.key);
  }
  return out;
}
const distractors = corpus.papers.filter((p) => p.role === "distractor").map((p) => p.key);
const trails = {};
for (const cur of corpus.currentPapers) trails[cur] = { D0: [cur, ...citedCore(cur)], D3: [cur, ...citedCore(cur), ...distractors] };

// ----- 질문 키 해석(제목 키 없음)
const surname = (s) => (s ?? "").replace(/[^\p{L}\s\-']/gu, " ").trim().split(/\s+/).pop()?.toLowerCase() ?? "";
function firstAuthorSurname(ref) {
  const a = Array.isArray(ref.authors) ? ref.authors[0] : ref.authors;
  if (a) return surname(String(a).split(/,| and /)[0]);
  return (ref.label ?? "").replace(/[^\p{L}\s\-']/gu, " ").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}
function refYear(ref) {
  if (ref.year) return String(ref.year);
  const m = (ref.label ?? "").match(/(\d{4})/) ?? (ref.title ?? "").match(/(\d{4})\s*$/);
  return m ? m[1] : null;
}
function parseKeys(text) {
  const keys = [];
  for (const m of text.matchAll(/\[(\d+)\]/g)) keys.push({ type: "num", n: m[1], raw: m[0] });
  for (const m of text.matchAll(/(\d+)\s*번\s*문헌/g)) keys.push({ type: "num", n: m[1], raw: m[0] });
  for (const m of text.matchAll(/([A-Z][\p{L}'\-]+)\s+et al\.?,?(?:\s*[\(\[]?\s*(\d{4}))?/gu)) keys.push({ type: "author", name: m[1].toLowerCase(), year: m[2] ?? null, raw: m[0] });
  return keys;
}
function resolveKeys(cur, text) {
  const refs = papers[cur].references;
  const out = { resolved: [], ambiguous: [], unmatched: [] };
  for (const k of parseKeys(text)) {
    const hits = Object.entries(refs).filter(([, r]) => (k.type === "num" ? (r.label ?? "").trim() === `[${k.n}]` : firstAuthorSurname(r) === k.name && (!k.year || refYear(r) === k.year)));
    if (hits.length === 1) { if (!out.resolved.some((x) => x.refKey === hits[0][0])) out.resolved.push({ key: k.raw, refKey: hits[0][0], ref: hits[0][1] }); }
    else if (hits.length > 1) out.ambiguous.push({ key: k.raw, n: hits.length });
    else out.unmatched.push({ key: k.raw });
  }
  return out;
}
const linkedPaper = (ref) => corpus.papers.find((c) => (ref.arxivId && ref.arxivId === c.arxivId) || (!ref.arxivId && norm(ref.title ?? "").startsWith(c.titlePrefix)))?.key ?? corpus.papers.find((c) => norm(ref.title ?? "").startsWith(c.titlePrefix))?.key ?? null;

// ----- 선택 함수
const top = (scored, filter, n) => scored.filter(filter).sort((a, b) => b.s - a.s).slice(0, n);
const idOf = (x) => x.paper + ":" + x.id;
function selectC1(scored, q, set, resolved) {
  const B5 = top(scored, (p) => set.has(p.paper), K);
  if (!resolved.length) return { top: B5, ctxN: 0, citedN: 0, keyed: false };
  const ctxChunks = new Set(papers[q.current].citations.filter((c) => resolved.some((r) => r.refKey === c.refKey)).map((c) => c.chunkId).filter(Boolean));
  const ctx = top(scored, (p) => p.paper === q.current && ctxChunks.has(p.id), SLOT_A);
  const linked = [...new Set(resolved.map((r) => linkedPaper(r.ref)).filter((k) => k && k !== q.current && set.has(k)))];
  const cited = top(scored, (p) => linked.includes(p.paper), SLOT_B);
  const taken = new Set();
  const out = [];
  for (const c of [...ctx, ...cited]) if (!taken.has(idOf(c))) { taken.add(idOf(c)); out.push(c); }
  for (const c of top(scored, (p) => set.has(p.paper), K + out.length)) { if (out.length >= K) break; if (!taken.has(idOf(c))) { taken.add(idOf(c)); out.push(c); } }
  return { top: out.slice(0, K), ctxN: ctx.length, citedN: cited.length, keyed: true };
}
function selectC2(scored, q, set, lambda) {
  const nb = new Set([q.current, ...citedCore(q.current)]);
  return top(scored.map((p) => ({ ...p, s: p.s + (nb.has(p.paper) ? lambda : 0) })), (p) => set.has(p.paper), K);
}

// ----- 실행
const ARMS = ["A", "B", "B+cur", "C1", ...LAMBDAS.map((l) => `C2(${l})`)];
const rows = [];
for (const [qi, q] of Qs.entries()) {
  const qv = qvecs[qi];
  const scored = pool.map((p) => ({ ...p, s: dot(qv, p.vec) }));
  const groups = q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
  const keys = resolveKeys(q.current, q.question);
  for (const d of ["D0", "D3"]) {
    if (q.trail === "D3" && d === "D0") continue;
    const set = new Set(trails[q.current][d]);
    const B = top(scored, (p) => set.has(p.paper), K);
    const cur2 = top(scored, (p) => p.paper === q.current, CUR_RESERVE);
    const taken = new Set(cur2.map(idOf));
    const sel = {
      A: top(scored, (p) => p.paper === q.current, K),
      B,
      "B+cur": [...cur2, ...top(scored, (p) => set.has(p.paper), K + CUR_RESERVE).filter((c) => !taken.has(idOf(c)))].slice(0, K),
    };
    const c1 = selectC1(scored, q, set, keys.resolved);
    sel.C1 = c1.top;
    for (const l of LAMBDAS) sel[`C2(${l})`] = selectC2(scored, q, set, l);
    const r = { id: q.id, stratum: q.stratum, current: q.current, trail: d, keys: { resolved: keys.resolved.map((x) => x.key + "→" + x.refKey), ambiguous: keys.ambiguous, unmatched: keys.unmatched }, c1: { keyed: c1.keyed, ctxN: c1.ctxN, citedN: c1.citedN } };
    for (const arm of ARMS) {
      const t = sel[arm];
      const ids = new Set(t.map(idOf));
      const inTop = (g) => ids.has(g.paper + ":" + g.chunkId);
      const groupHit = groups.map((gr) => gr.some(inTop));
      const altHit = groups.map((gr) => gr.some(inTop) || (q.gold_alt ?? []).some((a) => gr.some((g) => g.paper === a.paper) && inTop(a)));
      r[arm] = {
        hit: groups.length === 0 ? null : groupHit.every(Boolean), altHit: groups.length === 0 ? null : altHit.every(Boolean),
        goldFound: groupHit.filter(Boolean).length, goldTotal: groups.length,
        distractor: t.filter((x) => meta[x.paper].role === "distractor").length,
        current: t.filter((x) => x.paper === q.current).length, top: t.map(idOf),
      };
    }
    rows.push(r);
  }
}
writeFileSync(outFile, JSON.stringify({ k: K, slotA: SLOT_A, slotB: SLOT_B, lambdas: LAMBDAS, arms: ARMS, trails, rows }, null, 1));

// ----- 요약
const strata = ["S1", "S2a", "S2b", "S3", "S4", "S5"];
const mean = (a) => (a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(2) : "-");
function signTest(w, l) { const n = w + l; if (!n) return 1; let c = 0, b = 1; for (let i = 0; i <= Math.min(w, l); i++) { if (i > 0) b = (b * (n - i + 1)) / i; c += b; } return Math.min(1, (2 * c) / 2 ** n); }
const same = (a, b) => a.top.length === b.top.length && a.top.every((x) => b.top.includes(x));
// 자체 검증: 같은 질의·pool이므로 A, B, B+cur의 상위 5개는 baseline.mjs와 같아야 한다.
{
  const bp = here(process.env.E3_BASELINE ?? ".work/baseline_results.json");
  if (existsSync(bp)) {
    const base = JSON.parse(readFileSync(bp, "utf8")).rows;
    let diff = 0;
    for (const b of base) { const r = rows.find((x) => x.id === b.id && x.trail === b.trail); for (const a of ["A", "B", "B+cur"]) if (!r || r[a].top.join() !== b[a].top.join()) diff++; }
    console.log(`자체 검증: A/B/B+cur 상위 5개가 baseline과 다른 경우 ${diff}건 (0이어야 함)`);
  }
}
console.log(`C1 슬롯 a=${SLOT_A}, b=${SLOT_B}, C2 λ=${LAMBDAS.join("/")}, 문항 ${Qs.length}`);
console.log("\n[키 해석] 문항별(D0 행): 해석됨 / 모호 / 불일치, C1 슬롯(문맥 후보 수/인용 논문 후보 수)");
for (const r of rows.filter((x) => x.trail === "D0" && ["S1", "S2a", "S4"].includes(x.stratum))) console.log(" ", r.id.padEnd(8), r.keys.resolved.join(",") || "-", "| 모호", JSON.stringify(r.keys.ambiguous.map((a) => a.key + "×" + a.n)), "| 불일치", JSON.stringify(r.keys.unmatched.map((a) => a.key)), "| ctx", r.c1.ctxN, "cited", r.c1.citedN);
for (const d of ["D0", "D3"]) {
  console.log(`\n== Trail ${d} == 층 n | hit 문항 수: ${ARMS.join(" / ")}`);
  for (const s of strata) {
    const rs = rows.filter((r) => r.trail === d && r.stratum === s);
    if (!rs.length) continue;
    console.log(s.padEnd(4), "n=" + rs.length, "|", ARMS.map((a) => (s === "S5" ? "-" : rs.filter((r) => r[a].hit).length)).join(" / "));
  }
  console.log(`-- 쌍체 비교(더 맞춘 − 덜 맞춘 문항 수, 정확 이항 부호 검정 p) C1·C2(0.01) 대 B / 대 B+cur`);
  for (const s of strata.filter((x) => x !== "S5")) {
    const rs = rows.filter((r) => r.trail === d && r.stratum === s);
    if (!rs.length) continue;
    const cmp = (arm, base) => { const w = rs.filter((r) => r[arm].hit && !r[base].hit).length, l = rs.filter((r) => !r[arm].hit && r[base].hit).length; return `+${w}-${l} (p=${signTest(w, l).toFixed(2)})`; };
    console.log(s.padEnd(4), "C1:B", cmp("C1", "B"), "| C1:B+cur", cmp("C1", "B+cur"), "| C2.01:B", cmp("C2(0.01)", "B"), "| C2.01:B+cur", cmp("C2(0.01)", "B+cur"));
  }
  console.log(`-- 방해 chunk 평균(상위5) ${ARMS.join(" / ")}`);
  for (const s of strata) { const rs = rows.filter((r) => r.trail === d && r.stratum === s); if (rs.length) console.log(s.padEnd(4), ARMS.map((a) => mean(rs.map((r) => r[a].distractor))).join(" / ")); }
  console.log(`-- 현재 논문 chunk 평균(상위5) B / B+cur / C1 / C2(0.01)`);
  for (const s of strata) { const rs = rows.filter((r) => r.trail === d && r.stratum === s); if (rs.length) console.log(s.padEnd(4), ["B", "B+cur", "C1", "C2(0.01)"].map((a) => mean(rs.map((r) => r[a].current))).join(" / ")); }
}
console.log("\n== 구조적 확인(DESIGN §3) ==");
for (const d of ["D0", "D3"]) {
  const get = (s) => rows.filter((r) => r.trail === d && r.stratum === s);
  const agree = (s) => { const rs = get(s); return `${rs.filter((r) => same(r.C1, r.B)).length}/${rs.length}`; };
  const s1 = get("S1");
  console.log(d, `S2b C1=B 일치 ${agree("S2b")} (기준 ≥5/6) | S3 일치 ${agree("S3")} (기준 ≥11/12) | S5 일치 ${agree("S5")} (기준 전부) | S2a A hit ${get("S2a").filter((r) => r.A.hit).length} (기준 0)`);
  console.log(d, `S1 키가 해석된 문항 ${s1.filter((r) => r.c1.keyed).length}/${s1.length}, 그중 인용 문맥 후보가 있어 슬롯을 확보한 문항 ${s1.filter((r) => r.c1.keyed && r.c1.ctxN > 0).length}`);
}
// 중단 기준
{
  const rs = rows.filter((r) => r.trail === "D0" && r.stratum === "S1");
  const w = rs.filter((r) => r.C1.hit && !r.B.hit).length, l = rs.filter((r) => !r.C1.hit && r.B.hit).length;
  console.log(`\n중단 기준(S1, D0): C1 더 맞춘 ${w} − B 더 맞춘 ${l} = ${w - l} ${w - l <= 1 ? "→ ≤1: 해석 전에 구현·키 해석 점검 필요" : "→ 기준 통과"}`);
}
// 연결 방식별(S2a+S4, D0)
const linkOf = Object.fromEntries(Qs.filter((q) => q.cited_links).map((q) => [q.id, q.cited_links.every((l) => l.via === "arxivId") ? "arxivId" : "title"]));
console.log("\n인용 연결 방식 하위 집합(S2a+S4, D0) | n | hit 문항 수 " + ARMS.join(" / "));
for (const v of ["arxivId", "title"]) { const rs = rows.filter((r) => r.trail === "D0" && linkOf[r.id] === v); console.log(v.padEnd(8), "n=" + rs.length, "|", ARMS.map((a) => rs.filter((r) => r[a].hit).length).join(" / ")); }
