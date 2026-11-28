/**
 * 정답 라벨을 쓰지 않는 점수 분포 통계(C2 이웃 prior의 가산점 λ를 고정하는 데만 쓴다).
 *   node scripts/score_stats.mjs [--questions questions_draft3.json]
 * baseline.mjs가 만든 chunk 임베딩 캐시(.work/emb_cache.json)를 쓰고 질문 임베딩만 모델로 계산한다. hit·Gold·문항 층 결과는 계산하지 않는다.
 * 출력: Trail D0 / D3에서 B(Trail 전체 flat) 상위 5개의 점수 폭(1위 − 5위)과 1위 − 6위 분위수.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const qFile = args.includes("--questions") ? args[args.indexOf("--questions") + 1] : common("data/questions_draft3.json");
const cache = JSON.parse(readFileSync(here(".work/emb_cache.json"), "utf8"));
const h = (s) => createHash("sha1").update(s).digest("hex");
env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../../../extension/public/models/", import.meta.url));
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const embedQ = async (t) => (await extractor(["query: " + t], { pooling: "mean", normalize: true })).tolist()[0];
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const corpus = JSON.parse(readFileSync(common("data/corpus.json"), "utf8"));
const papers = {};
for (const f of readdirSync(common(".work/parsed")).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(here(".work/parsed/" + f), "utf8"));
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
const citedCore = (cur) => { const out = []; for (const r of Object.values(papers[cur].references)) { const hit = corpus.papers.find((c) => c.role === "core" && c.key !== cur && (r.arxivId === c.arxivId || norm(r.title ?? "").startsWith(c.titlePrefix))); if (hit && !out.includes(hit.key)) out.push(hit.key); } return out; };
const dis = corpus.papers.filter((p) => p.role === "distractor").map((p) => p.key);
const pool = [];
for (const [k, d] of Object.entries(papers)) for (const p of d.sections.flatMap((s) => s.paragraphs).filter((p) => len(p.text) >= 50)) pool.push({ paper: k, vec: cache[h("passage: " + p.text)] });
const qs = JSON.parse(readFileSync(qFile, "utf8")).questions.filter((q) => q.track !== "skip");
const qvec = {};
for (const x of qs) qvec[x.id] = await embedQ(x.question);
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
for (const d of ["D0", "D3"]) {
  const g5 = [], g6 = [];
  for (const x of qs) {
    if (x.trail === "D3" && d === "D0") continue;
    const set = new Set([x.current, ...citedCore(x.current), ...(d === "D3" ? dis : [])]);
    const qv = qvec[x.id];
    const sc = pool.filter((p) => set.has(p.paper)).map((p) => dot(qv, p.vec)).sort((a, b) => b - a);
    g5.push(sc[0] - sc[4]); g6.push(sc[0] - sc[5]);
  }
  console.log(d, "n=" + g5.length, "1위−5위 점수 폭 p25/중앙값/p75:", [0.25, 0.5, 0.75].map((p) => q(g5, p).toFixed(4)).join(" / "), "| 1위−6위:", [0.25, 0.5, 0.75].map((p) => q(g6, p).toFixed(4)).join(" / "));
}
