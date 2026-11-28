/**
 * E1 임베딩(LLM 호출 없음). .work/e1_units.json의 단위와 질문을 multilingual-e5-small q8로 임베딩해 .work/e1_vectors.json에 쓴다.
 *   node scripts/e1_embed.mjs [--batch 16] [--out .work/e1_vectors.json]
 * 접두: 문서 `passage: `, 질문 `query: `. 정규화된 벡터(내적 = 코사인). run_title_query.mjs와 같은 모델·경로.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";

env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../../../extension/public/models/", import.meta.url));
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const BATCH = Number(opt("batch", "16"));
const OUT = opt("out", ".work/e1_vectors.json");
async function embed(texts, batch = BATCH) {
  const out = [];
  for (let i = 0; i < texts.length; i += batch) {
    const r = await extractor(texts.slice(i, i + batch), { pooling: "mean", normalize: true });
    out.push(...r.tolist().map((v) => v.map((x) => Math.round(x * 1e6) / 1e6)));
  }
  return out;
}
const units = JSON.parse(readFileSync(new URL("../.work/e1_units.json", import.meta.url), "utf8"));
const qs = [
  ...JSON.parse(readFileSync(new URL("../.work/e1_questions_draft3.json", import.meta.url), "utf8")).questions,
  ...JSON.parse(readFileSync(new URL("../.work/e1_supplement_rq2_candidates_v2.json", import.meta.url), "utf8")).questions,
];
const result = { questions: {}, units: {} };
const qv = await embed(qs.map((q) => `query: ${q.question}`));
qs.forEach((q, i) => (result.questions[q.id] = qv[i]));
for (const [paper, v] of Object.entries(units)) {
  result.units[paper] = {};
  for (const [arm, list] of Object.entries(v.arms)) {
    const t0 = Date.now();
    result.units[paper][arm] = await embed(list.map((u) => `passage: ${u.embed}`));
    console.error(paper, arm, list.length, `${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
writeFileSync(new URL(`../${OUT}`, import.meta.url), JSON.stringify(result));
console.error("done", Object.keys(result.questions).length, "questions");
