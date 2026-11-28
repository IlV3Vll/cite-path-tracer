/**
 * 수식 텍스트 표현 비교 임베딩(LLM 호출 없음). .work/math_repr_texts.json의 고유 텍스트를 multilingual-e5-small q8로 batch 1로 임베딩한다.
 *   node math_repr_embed.mjs [--out .work/math_repr_vecs.json] [--check 30]
 * --check N: 무작위 N개를 다시 임베딩해 1−cos 최대값을 stderr에 쓴다(재현성 점검).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "../../../frontend/node_modules/@huggingface/transformers/src/transformers.js";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const e3 = (p) => fileURLToPath(new URL(`../../e3-relation/${p}`, import.meta.url)); // 공용 데이터(.work, corpus.json)는 e3-relation에 있다
env.allowRemoteModels = false;
env.localModelPath = here("../../frontend/public/models/");
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const OUT = opt("out", ".work/math_repr_vecs.json");
const CHECK = Number(opt("check", "30"));
const { texts } = JSON.parse(readFileSync(e3(".work/math_repr_texts.json"), "utf8"));
const one = async (t) => (await extractor([t], { pooling: "mean", normalize: true })).tolist()[0];
const vecs = [];
const t0 = Date.now();
for (let i = 0; i < texts.length; i++) {
  vecs.push(await one(texts[i]));
  if ((i + 1) % 200 === 0) console.error(i + 1, "/", texts.length, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
writeFileSync(e3(OUT), JSON.stringify(vecs.map((v) => v.map((x) => Math.round(x * 1e7) / 1e7))));
// 재현성 점검(고정 시드 대신 균등 간격)
let worst = 0;
for (let j = 0; j < CHECK; j++) {
  const i = Math.floor((j * texts.length) / CHECK);
  const v = await one(texts[i]);
  let d = 0; for (let k = 0; k < v.length; k++) d += v[k] * vecs[i][k];
  worst = Math.max(worst, 1 - d);
}
console.error("재현성 점검", CHECK, "개 | 1−cos 최대", worst.toExponential(2), "| 총", ((Date.now() - t0) / 1000).toFixed(0), "s");
