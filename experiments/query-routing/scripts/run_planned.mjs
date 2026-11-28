/**
 * 서버 계획기가 만든 검색 계획(질의 목록)으로 검색했을 때의 근거 recall을, 계획 없이 질문 그대로 검색한 경우와 비교한다.
 *
 *   node run_planned.mjs <qasper.jsonl> <plans_eval.jsonl> [--gold first|union] [--cache dir]
 *        [--k-table "1:5,2:5,3:3,4:2"] [--fixed-k 3,5,7,10] [--joint-k 6,10]
 *
 * plans_eval.jsonl은 `eval_planner.py plans`의 출력이다. 이 스크립트는 LLM을 호출하지 않는다(검색만 한다).
 * 임베딩은 제품과 같은 multilingual-e5-small q8이며 extension/public/models/ 에 모델이 필요하다.
 *
 * 클라이언트와 같은 코드를 쓴다: 계획 검증(parsePlan)과 순위 교대 병합(mergeByRank)은 extension/src/lib/chat/queryPlan.ts를 직접 불러온다.
 * 계획을 얻지 못한 질문(error, 해석 불가)은 클라이언트처럼 질문 그대로 top-5로 대체한다.
 * no_retrieval로 판단한 질문은 근거 0건(recall 0)으로 센다. Qasper 질문은 모두 논문 근거가 필요한 정보 탐색형이라 이 판단은 오류에 해당한다.
 * scope가 global인 질의에는 논문 초록을 근거 1건으로 앞에 붙인다(제품과 같은 동작. Qasper 정답 chunk가 아니므로 슬롯만 쓴다).
 *
 * --k-table은 서버 k 표(planner.py K_BY_QUERY_COUNT)를 분석 시점에 바꿔 본다. LLM을 다시 호출하지 않고 k만 바꿔 재계산한다.
 * 단일 질문 비교용 고정 k(--fixed-k)는 계획기의 평균 근거 수와 맞춰 읽는다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
import { mergeByRank, parsePlan } from "../../../extension/src/lib/chat/queryPlan.ts";
import { keptChunks, pairQuestions, passageText, questionsWithGold, textKey } from "./qasper_eval_common.mjs";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const [dataFile, plansFile] = args;
if (!dataFile || !plansFile) {
  console.error("usage: node run_planned.mjs <qasper.jsonl> <plans_eval.jsonl> [--gold first|union] [--cache dir] [--k-table 1:5,2:5,3:3,4:2] [--fixed-k 3,5,7,10] [--joint-k 6,10] [--tag luna] [--heading-prefix] [--items-out file]");
  process.exit(1);
}
const goldMode = opt("gold", "first");
const tag = opt("tag", "") ? `_${opt("tag")}` : ""; // 모델별 결과가 서로 덮어쓰이지 않게 출력 이름에 붙인다
const cacheDir = opt("cache", "cache");
const itemsOut = opt("items-out", ""); // 질문별 결과(짝 비교·부트스트랩용). 없으면 집계만 쓴다
const headingPrefix = args.includes("--heading-prefix"); // 섹션 제목을 chunk 임베딩 입력 앞에 붙인다(기본: 본문만, 제품과 같음)
const fixedKs = opt("fixed-k", "3,5,7,10").split(",").map(Number);
const jointKs = opt("joint-k", "6,10").split(",").map(Number);
const kTable = opt("k-table") ? Object.fromEntries(opt("k-table").split(",").map((p) => p.split(":").map(Number))) : null;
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
async function chunkVectors(paper, chunks) {
  // 접두 여부가 다르면 벡터도 다르므로 캐시 키에 넣는다(끈 상태의 키는 이전과 같아 기존 캐시를 그대로 쓴다).
  const key = createHash("sha1").update(paper.paper_id + "|" + chunks.map((c) => c.chunk_id + c.text.length).join(",") + (headingPrefix ? "|heading" : "")).digest("hex");
  const path = `${cacheDir}/${key}.json`;
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  const vecs = await embed(chunks.map((c) => passageText(c, headingPrefix)));
  writeFileSync(path, JSON.stringify(vecs));
  return vecs;
}

const plans = new Map(readFileSync(plansFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.key, r]));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const round = (x, d = 3) => (Number.isFinite(x) ? +x.toFixed(d) : null);

/** 한 질의의 순위 목록(제품의 RetrievedContext 모양). */
function makeRetrieve(paper, kept, vecs) {
  return async (text, k) => {
    const [qv] = await embed(["query: " + text]);
    return kept
      .map((c, i) => ({ c, s: dot(qv, vecs[i]) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, k)
      .map(({ c, s }, i) => ({ paperId: paper.paper_id, chunkId: c.chunk_id, text: c.text, referenceIds: [], score: s, rank: i + 1 }));
  };
}

/** 계획 하나를 적용해 근거 chunkId 목록과 상태를 돌려준다. */
async function applyPlan(entry, retrieve, paper, question) {
  const parsed = entry?.plan ? parsePlan(entry.plan) : null;
  if (!parsed) {
    const top5 = await retrieve(question, 5); // 클라이언트의 fallback과 같다
    return { ids: top5.map((c) => c.chunkId), status: "fallback" };
  }
  if (parsed.action === "no_retrieval") return { ids: [], status: "no_retrieval" };
  const table = kTable ?? null;
  const n = parsed.queries.length;
  const lists = [];
  for (const q of parsed.queries) {
    const k = table ? table[n] ?? q.k : q.k;
    const found = await retrieve(q.text, k);
    const abstract = paper.abstract && q.scope === "global"
      ? [{ paperId: paper.paper_id, chunkId: "__abstract__", text: paper.abstract, referenceIds: [], score: 0, rank: 1, source: "abstract" }]
      : [];
    lists.push([...abstract, ...found]);
  }
  return { ids: mergeByRank(lists).map((c) => c.chunkId), status: "plan", queries: n };
}

const score = (ids, gold) => { const f = ids.filter((id) => gold.has(id)).length; return { hit: f > 0 ? 1 : 0, rec: f / gold.size }; };
const single = []; // {bucket, method, size, rec, hit, status}
const pairRows = []; // {method, size, both, rec}
let missingPlans = 0, missingPairPlans = 0, papersUsed = 0;
const papers = readFileSync(dataFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

for (const paper of papers) {
  const kept = keptChunks(paper);
  if (kept.length < 2) continue;
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  const vecs = await chunkVectors(paper, kept);
  const retrieve = makeRetrieve(paper, kept, vecs);
  papersUsed++;
  const qs = questionsWithGold(paper, keptIds, goldMode);

  for (const q of qs) {
    const entry = plans.get(textKey(q.raw));
    if (!entry) { missingPlans++; continue; }
    const bucket = q.gold.size === 1 ? "1" : q.gold.size <= 3 ? "2-3" : "4+";
    const applied = await applyPlan(entry, retrieve, paper, q.raw);
    const s = score(applied.ids, q.gold);
    const key = textKey(q.raw);
    single.push({ key, bucket, method: "planner", size: applied.ids.length, status: applied.status, ...s });
    for (const k of fixedKs) {
      const ids = (await retrieve(q.raw, k)).map((c) => c.chunkId);
      single.push({ key, bucket, method: `fixed-${k}`, size: ids.length, status: "fixed", ...score(ids, q.gold) });
    }
  }

  for (const p of pairQuestions(qs)) {
    const entry = plans.get(textKey(p.text));
    if (!entry) { missingPairPlans++; continue; }
    const applied = await applyPlan(entry, retrieve, paper, p.text);
    const sa = score(applied.ids, p.a.gold), sb = score(applied.ids, p.b.gold);
    pairRows.push({ key: textKey(p.text), method: "planner", size: applied.ids.length, both: sa.hit && sb.hit ? 1 : 0, rec: (sa.rec + sb.rec) / 2, status: applied.status });
    for (const K of jointKs) {
      const joint = (await retrieve(p.text, K)).map((c) => c.chunkId);
      const ja = score(joint, p.a.gold), jb = score(joint, p.b.gold);
      pairRows.push({ key: textKey(p.text), method: `joint K=${K}`, size: joint.length, both: ja.hit && jb.hit ? 1 : 0, rec: (ja.rec + jb.rec) / 2, status: "fixed" });
      // 이상적 분할(질문을 사람이 나눴다고 가정, 질문별 K/2): 계획기가 이 상한에 얼마나 가까운지 본다
      const ra = await retrieve(p.a.text, K / 2), rb = await retrieve(p.b.text, K / 2);
      const union = [...new Set([...ra, ...rb].map((c) => c.chunkId))];
      const oa = score(union, p.a.gold), ob = score(union, p.b.gold);
      pairRows.push({ key: textKey(p.text), method: `ideal-split K=${K}`, size: union.length, both: oa.hit && ob.hit ? 1 : 0, rec: (oa.rec + ob.rec) / 2, status: "fixed" });
    }
  }
}

const methods = (rows) => [...new Set(rows.map((r) => r.method))];
function singleTable(filter, title) {
  console.log(`\n${title}`);
  const out = methods(single).map((m) => {
    const r = single.filter((x) => x.method === m && filter(x));
    return { 방식: m, n: r.length, "평균 근거 수": round(mean(r.map((x) => x.size)), 2), recall: round(mean(r.map((x) => x.rec))), "hit(≥1)": round(mean(r.map((x) => x.hit))) };
  }).filter((r) => r.n > 0);
  console.table(out);
  return out;
}
const planned = single.filter((x) => x.method === "planner");
const statusCount = (rows) => Object.fromEntries([...new Set(rows.map((r) => r.status))].map((s) => [s, rows.filter((r) => r.status === s).length]));
console.log(JSON.stringify({ goldMode, kTable: kTable ?? "계획이 준 k(서버 표)", papers: papersUsed, singleQuestions: planned.length, missingPlans, pairs: pairRows.filter((r) => r.method === "planner").length, missingPairPlans }));
console.log("단일 질문 계획 상태:", statusCount(planned));
const result = { config: { dataFile, plansFile, goldMode, kTable, fixedKs, jointKs, headingPrefix }, status: { single: statusCount(planned), pair: statusCount(pairRows.filter((r) => r.method === "planner")) }, missing: { single: missingPlans, pair: missingPairPlans } };
result.single = singleTable(() => true, "단일 질문: 계획 기반 vs 질문 그대로 고정 k (같은 평균 근거 수끼리 비교해서 읽는다)");
result.singleByBucket = {};
for (const b of ["1", "2-3", "4+"]) result.singleByBucket[b] = singleTable((x) => x.bucket === b, `단일 질문, 정답 chunk 수 = ${b}`);

console.log("\n복합 질문(두 질문을 한 문장으로): 계획 기반 vs joint vs 이상적 분할");
result.pair = methods(pairRows).map((m) => {
  const r = pairRows.filter((x) => x.method === m);
  return { 방식: m, n: r.length, "평균 근거 수": round(mean(r.map((x) => x.size)), 2), "두 질문 모두 적중(≥1)": round(mean(r.map((x) => x.both))), "평균 recall": round(mean(r.map((x) => x.rec))) };
});
console.table(result.pair);
const metaPath = `${plansFile}.meta.json`; // eval_planner.py plans가 남긴 계획 생성 모델 정보
if (existsSync(metaPath)) result.plannerMeta = JSON.parse(readFileSync(metaPath, "utf8"));
const outName = `results_planned_${goldMode}${tag}.json`;
writeFileSync(outName, JSON.stringify(result, null, 1));
console.log(`\n저장: ${outName}`);
if (itemsOut) writeFileSync(itemsOut, JSON.stringify({ config: result.config, single, pair: pairRows }));
