/**
 * E3 기준선: 조건 C(관계 인식 검색)를 만들기 전에 A, B, B+cur의 검색 결과만 측정한다.
 *   node scripts/baseline.mjs --questions questions_draft3.json [--parsed .work/parsed] [--out .work/baseline_results.json]
 *
 * 설정은 제품의 질문 원문 경로를 재구현한 것이다(제품 코드 경로를 그대로 부르지 않는다):
 *   multilingual-e5-small q8, 질의 "query: ", chunk "passage: ", 공백 정리 후 50자 미만 chunk 제외, 코사인(정규화 내적) 상위 k=5, 플래너 off.
 * 조건:
 *   A     현재 논문 chunk만 검색
 *   B     Trail 전체 flat 검색 (현재 구현과 같은 방식)
 *   B+cur 통제 arm. 현재 논문 유사도 상위 2개를 먼저 확보하고 나머지 3개를 B 순위에서 채운다(중복 제외).
 *         관계 정보 없이 "현재 논문 슬롯 2개 예약"만 한 것으로, C의 a=2와 같은 예약 크기. 2는 튜닝한 값이 아니다.
 * Trail: D0 = 현재 논문 + 코어 안에서 현재 논문이 인용한 논문(arXiv ID 일치, 없으면 정규화한 제목 접두 일치), D3 = D0 + 방해 논문 전부.
 * 결과: hit(S1–S3은 Gold 중 하나라도, S4는 gold_groups의 각 그룹에서 하나씩, S5는 없음), 방해 논문 chunk 유입 수, 현재 논문 chunk 수, 상위 5개 chunk id.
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
const outFile = opt("out", here(process.env.E3_BASELINE ?? ".work/baseline_results.json"));
const K = 5, CUR_RESERVE = 2, MIN_CHARS = 50;
mkdirSync(here(".work"), { recursive: true });

const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const meta = Object.fromEntries(corpus.papers.map((p) => [p.key, p]));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const missing = corpus.papers.filter((p) => !papers[p.key]).map((p) => p.key);
if (missing.length) { console.error("파싱 결과가 없는 논문:", missing.join(", ")); process.exit(1); }

// ----- 임베딩(텍스트 해시 캐시)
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
writeFileSync(cachePath, JSON.stringify(cache));

// ----- Gold chunk가 검색 pool에 있는지 확인(짧은 chunk 제외 기준에 걸리거나 ID가 틀리면 경고)
const poolIds = new Set(pool.map((p) => p.paper + ":" + p.id));
const qAll = JSON.parse(readFileSync(qFile, "utf8")).questions;
for (const q of qAll) for (const g of [...q.gold, ...(q.gold_alt ?? [])]) if (!poolIds.has(g.paper + ":" + g.chunkId)) console.error("경고: Gold chunk가 검색 pool에 없음:", q.id, g.paper + ":" + g.chunkId);

// ----- Trail 구성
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

// ----- 검색
const Qs = JSON.parse(readFileSync(qFile, "utf8")).questions.filter((q) => q.track !== "skip");
const top = (scored, set, n) => scored.filter((p) => set.has(p.paper)).sort((a, b) => b.s - a.s).slice(0, n);
const rows = [];
for (const q of Qs) {
  const [qv] = await embed(["query: " + q.question]);
  const scored = pool.map((p) => ({ ...p, s: dot(qv, p.vec) }));
  for (const d of ["D0", "D3"]) {
    if (q.trail === "D3" && d === "D0") continue;
    const set = new Set(trails[q.current][d]);
    const A = top(scored, new Set([q.current]), K);
    const B = top(scored, set, K);
    const cur2 = top(scored, new Set([q.current]), CUR_RESERVE);
    const taken = new Set(cur2.map((c) => c.paper + ":" + c.id));
    const Bcur = [...cur2, ...top(scored, set, K + CUR_RESERVE).filter((c) => !taken.has(c.paper + ":" + c.id))].slice(0, K);
    const r = { id: q.id, stratum: q.stratum, current: q.current, trail: d };
    for (const [arm, t] of Object.entries({ A, B, "B+cur": Bcur })) {
      const ids = new Set(t.map((x) => x.paper + ":" + x.id));
      const groups = q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
      const inTop = (g) => ids.has(g.paper + ":" + g.chunkId);
      const groupHit = groups.map((gr) => gr.some(inTop));
      // 보조: 그룹과 같은 논문의 대체 Gold(gold_alt)도 인정
      const altGroupHit = groups.map((gr) => gr.some(inTop) || (q.gold_alt ?? []).some((a) => gr.some((g) => g.paper === a.paper) && inTop(a)));
      r[arm] = {
        hit: groups.length === 0 ? null : groupHit.every(Boolean),
        goldFound: groupHit.filter(Boolean).length, goldTotal: groups.length,
        altHit: groups.length === 0 ? null : altGroupHit.every(Boolean),
        distractor: t.filter((x) => meta[x.paper].role === "distractor").length,
        current: t.filter((x) => x.paper === q.current).length,
        top: t.map((x) => x.paper + ":" + x.id),
      };
    }
    rows.push(r);
  }
}
writeFileSync(outFile, JSON.stringify({ k: K, curReserve: CUR_RESERVE, minChars: MIN_CHARS, trails, rows }, null, 1));

// ----- 요약(문항 수)
const arms = ["A", "B", "B+cur"];
const mean = (a) => (a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(2) : "-");
console.log("Trail 구성:", JSON.stringify(trails));
console.log("\n층 Trail n | hit 문항 수 A / B / B+cur | 상위5 방해 chunk 평균 A / B / B+cur | 상위5 현재논문 chunk 평균 B / B+cur");
for (const d of ["D0", "D3"]) for (const s of ["S1", "S2a", "S2b", "S3", "S4", "S5"]) {
  const rs = rows.filter((r) => r.trail === d && r.stratum === s);
  if (!rs.length) continue;
  const hits = arms.map((a) => (s === "S5" ? "-" : rs.filter((r) => r[a].hit).length));
  console.log(s.padEnd(4), d, "n=" + rs.length, "|", hits.join(" / "), "|", arms.map((a) => mean(rs.map((r) => r[a].distractor))).join(" / "), "|", mean(rs.map((r) => r.B.current)), "/", mean(rs.map((r) => r["B+cur"].current)));
}
// ----- 인용 연결 방식 하위 집합: S2a·S4 중 인용 논문이 식별자(arXiv ID)로 연결되는가, 제목 대체로만 연결되는가
const linkOf = Object.fromEntries(Qs.filter((q) => q.cited_links).map((q) => [q.id, q.cited_links.every((l) => l.via === "arxivId") ? "arxivId" : "title"]));
console.log("\n인용 연결 방식 하위 집합(S2a+S4, D0) | n | hit 문항 수 A / B / B+cur");
for (const v of ["arxivId", "title"]) {
  const rs = rows.filter((r) => r.trail === "D0" && linkOf[r.id] === v);
  console.log(v.padEnd(8), "n=" + rs.length, "|", arms.slice(0, 3).map((a) => rs.filter((r) => r[a].hit).length).join(" / "));
}
