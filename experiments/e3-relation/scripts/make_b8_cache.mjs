/**
 * batch_check.mjs가 만든 .work/batch_8.json(제품과 같은 batch 8, 논문 단위, 문단 순서)을 하네스의 임베딩 캐시 형식으로 바꾼다.
 *   node scripts/make_b8_cache.mjs  → .work/emb_cache_b8.json
 * 하네스는 E3_EMB_CACHE=.work/emb_cache_b8.json 으로 이 캐시만 쓴다(질문 벡터는 baseline.mjs가 한 개씩 계산해 추가).
 * 같은 본문의 chunk가 둘 이상이면 마지막 벡터 하나만 남는다(중복 수를 출력한다).
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const h = (s) => createHash("sha1").update(s).digest("hex");
const len = (t) => t.replace(/\s+/g, " ").trim().length;
const parsedDir = common(".work/parsed");
const papers = {};
for (const f of readdirSync(parsedDir).filter((x) => x.endsWith(".json"))) papers[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(`${parsedDir}/${f}`, "utf8"));
const texts = [];
for (const key of Object.keys(papers).sort()) for (const p of papers[key].sections.flatMap((s) => s.paragraphs)) if (len(p.text) >= 50) texts.push("passage: " + p.text);
const vecs = JSON.parse(readFileSync(here(".work/batch_8.json"), "utf8"));
if (vecs.length !== texts.length) throw new Error(`chunk 수 불일치 ${vecs.length} vs ${texts.length}`);
const cache = {}; let dup = 0;
texts.forEach((t, i) => { if (cache[h(t)]) dup++; cache[h(t)] = vecs[i].map((x) => +x.toFixed(6)); });
writeFileSync(here(".work/emb_cache_b8.json"), JSON.stringify(cache));
console.log(`chunk ${texts.length}개, 서로 다른 본문 ${Object.keys(cache).length}개, 중복 ${dup}`);
