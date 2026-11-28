/**
 * E3 보조 탐색 O1: 로컬 임베딩 기반 논문 단위 라우팅(서버 전송·API 계약 변경 없음).
 *   node scripts/o1.mjs --questions questions_draft3.json [--parsed .work/parsed] [--out .work/o1_results.json]
 *
 * 프로토콜(DESIGN_DRAFT3 §6):
 *   논문 벡터 = 제목 + 초록 chunk의 임베딩("passage: " + 제목 + ". " + 초록).
 *   질문(질의 "query: ")과 논문 벡터의 코사인 점수가 (Trail 안 최고 점수 − δ) 이상인 논문만 남기고, 그 안에서 chunk를 검색한다(k=5, baseline.mjs와 같은 설정).
 *   fail-open: 제목·초록 벡터를 만들 수 없는 논문은 항상 남긴다.
 * δ는 평가 문항에서 고르지 않는다. 아래 스윕을 전부 보고하며 어느 값도 "선택"하지 않는다(민감도 분석, 탐색 실험).
 * 변형:
 *   O1          프로토콜 그대로. 현재 논문도 점수가 낮으면 빠질 수 있다.
 *   O1+keepcur  프로토콜 밖의 변형: 현재 논문은 항상 남긴다. 사용자가 읽는 페이지는 항상 검색 범위에 있다는 가정을 넣은 것이라 별도 표시한다.
 * 비교 기준: B(δ=∞, 라우팅 없음)는 baseline.mjs의 B와 같아야 한다(자체 검증으로 출력). 질의가 같으므로 임베딩 캐시(.work/emb_cache.json)를 공유한다.
 * 한계: 문항 수가 작고(층당 6~12) 문항·Gold 작성자와 채점 기준 작성자가 같다. 합성 코퍼스 8편이라 일반화하지 않는다.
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
const outFile = opt("out", here(".work/o1_results.json"));
const K = 5, MIN_CHARS = 50;
// δ 스윕: e5 점수가 좁은 구간에 몰리므로(실험 C) 작은 값부터 넓게 훑는다. 0은 최고 점수 논문만, Infinity는 라우팅 없음(=B).
const DELTAS = [0, 0.01, 0.02, 0.03, 0.05, 0.08, Infinity];
mkdirSync(here(".work"), { recursive: true });

const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const meta = Object.fromEntries(corpus.papers.map((p) => [p.key, p]));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const missing = corpus.papers.filter((p) => !papers[p.key]).map((p) => p.key);
if (missing.length) { console.error("파싱 결과가 없는 논문:", missing.join(", ")); process.exit(1); }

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

// ----- chunk pool (baseline.mjs와 같은 기준)
const pool = [];
for (const [key, d] of Object.entries(papers)) {
  const cs = d.sections.flatMap((s) => s.paragraphs).filter((p) => len(p.text) >= MIN_CHARS);
  const vecs = await embed(cs.map((c) => "passage: " + c.text));
  cs.forEach((c, i) => pool.push({ paper: key, id: c.chunkId, vec: vecs[i] }));
}

// ----- 논문 벡터: 제목 + 초록 chunk. 제목의 "Thanks: ..." 같은 각주 꼬리는 파서 부산물이라 잘라낸다.
const cleanTitle = (t) => (t ?? "").replace(/Thanks:.*$/s, "").replace(/\s+/g, " ").trim();
const paperVec = {};
const paperText = {};
for (const [key, d] of Object.entries(papers)) {
  const ab = d.sections.filter((s) => (s.heading ?? "").trim().toLowerCase() === "abstract").flatMap((s) => s.paragraphs.map((p) => p.text)).join(" ");
  const title = cleanTitle(d.title);
  if (!title && !ab.trim()) continue; // fail-open: 벡터 없음 → 항상 남김
  paperText[key] = title + ". " + ab.replace(/\s+/g, " ").trim();
}
{
  const keys = Object.keys(paperText);
  const vs = await embed(keys.map((k) => "passage: " + paperText[k]));
  keys.forEach((k, i) => { paperVec[k] = vs[i]; });
}
writeFileSync(cachePath, JSON.stringify(cache));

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

// ----- 라우팅과 검색
function route(qv, trailPapers, delta, keepCur, cur) {
  const sc = Object.fromEntries(trailPapers.filter((p) => paperVec[p]).map((p) => [p, dot(qv, paperVec[p])]));
  const best = Math.max(...Object.values(sc));
  return new Set(trailPapers.filter((p) => !(p in sc) || sc[p] >= best - delta || (keepCur && p === cur)));
}
const top = (scored, set, n) => scored.filter((p) => set.has(p.paper)).sort((a, b) => b.s - a.s).slice(0, n);

const Qs = JSON.parse(readFileSync(qFile, "utf8")).questions.filter((q) => q.track !== "skip");
const groupsOf = (q) => q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
const rows = [];
for (const q of Qs) {
  const [qv] = await embed(["query: " + q.question]);
  const scored = pool.map((p) => ({ ...p, s: dot(qv, p.vec) }));
  const groups = groupsOf(q);
  for (const d of ["D0", "D3"]) {
    if (q.trail === "D3" && d === "D0") continue;
    const tp = trails[q.current][d];
    for (const variant of ["O1", "O1+keepcur"]) for (const delta of DELTAS) {
      const kept = route(qv, tp, delta, variant === "O1+keepcur", q.current);
      const t = top(scored, kept, K);
      const ids = new Set(t.map((x) => x.paper + ":" + x.id));
      const inTop = (g) => ids.has(g.paper + ":" + g.chunkId);
      rows.push({
        id: q.id, stratum: q.stratum, current: q.current, trail: d, variant, delta: String(delta),
        kept: [...kept], keptN: kept.size,
        // 라우팅 재현율: 각 Gold 그룹에서 적어도 한 Gold의 논문이 남았는가(남지 않으면 chunk 검색이 정답을 가질 수 없다)
        goldPaperKept: groups.length === 0 ? null : groups.every((gr) => gr.some((g) => kept.has(g.paper))),
        hit: groups.length === 0 ? null : groups.map((gr) => gr.some(inTop)).every(Boolean),
        distractor: t.filter((x) => meta[x.paper].role === "distractor").length,
        top: t.map((x) => x.paper + ":" + x.id),
      });
    }
  }
}
writeFileSync(outFile, JSON.stringify({ k: K, deltas: DELTAS.map(String), paperText, rows }, null, 1));

// ----- 요약
const strata = ["S1", "S2a", "S2b", "S3", "S4", "S5"];
const mean = (a) => (a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(2) : "-");
const find = (id, d, variant, delta) => rows.find((r) => r.id === id && r.trail === d && r.variant === variant && r.delta === String(delta));
console.log("논문 벡터 입력(앞 80자):");
for (const k of Object.keys(paperText)) console.log(" ", k.padEnd(7), paperText[k].slice(0, 80).replace(/\n/g, " "));
// 자체 검증: δ=∞는 라우팅이 없으므로 baseline.mjs의 B와 hit이 같아야 한다. 같은 질의·pool이므로 .work/baseline_results.json이 있으면 대조한다.
const bpath = here(process.env.E3_BASELINE ?? ".work/baseline_results.json");
if (existsSync(bpath)) {
  const base = JSON.parse(readFileSync(bpath, "utf8")).rows;
  let diff = 0;
  for (const b of base) { const r = find(b.id, b.trail, "O1", Infinity); if (r && (r.hit !== b.B.hit || r.top.join() !== b.B.top.join())) diff++; }
  console.log(`\n자체 검증: δ=∞(O1)와 baseline B의 상위 5개 불일치 ${diff}건 (0이어야 함)`);
}
for (const d of ["D0", "D3"]) for (const variant of ["O1", "O1+keepcur"]) {
  console.log(`\n== ${variant}, Trail ${d} == 열: δ별 [hit 문항 수 / Gold 논문 유지 문항 수 / 방해 chunk 평균 / 남은 논문 수 평균], B−대비 won/lost는 hit 기준`);
  console.log("층   n  | " + DELTAS.map((x) => ("δ=" + x).padEnd(24)).join("| "));
  for (const s of strata) {
    const ids = [...new Set(rows.filter((r) => r.trail === d && r.stratum === s).map((r) => r.id))];
    if (!ids.length) continue;
    const cells = DELTAS.map((delta) => {
      const rs = ids.map((id) => find(id, d, variant, delta));
      const inf = ids.map((id) => find(id, d, variant, Infinity));
      const hits = s === "S5" ? "-" : rs.filter((r) => r.hit).length;
      const kept = s === "S5" ? "-" : rs.filter((r) => r.goldPaperKept).length;
      const won = rs.filter((r, i) => r.hit && !inf[i].hit).length, lost = rs.filter((r, i) => !r.hit && inf[i].hit).length;
      return `${hits}/${kept}/${mean(rs.map((r) => r.distractor))}/${mean(rs.map((r) => r.keptN))} +${won}-${lost}`.padEnd(24);
    });
    console.log(s.padEnd(4), String(ids.length).padEnd(2), "| " + cells.join("| "));
  }
}
