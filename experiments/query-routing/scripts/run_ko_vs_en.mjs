/**
 * 같은 질문을 영어 원문과 한국어 번역으로 검색했을 때 정답 chunk를 얼마나 잡는지 비교한다(논문 본문은 영어).
 *   node run_ko_vs_en.mjs <qasper.jsonl> <qasper_ko_sample.jsonl> [--gold first|union] [--cache dir]
 * 번역은 AI가 작성했고 사람 검수 전이다(reviewed=false). n이 작아 경향 확인용이다.
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const goldMode = opt("gold", "first"), cacheDir = opt("cache", "cache");
env.allowRemoteModels = false;
env.localModelPath = new URL("../../../extension/public/models/", import.meta.url).pathname;
const ex = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const embed = async (t) => (await ex(t, { pooling: "mean", normalize: true })).tolist();
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (s) => s.replace(/\s+/g, " ").trim();
const papers = new Map(readFileSync(args[0], "utf8").split("\n").filter(Boolean).map((l) => { const p = JSON.parse(l); return [p.paper_id, p]; }));
const samples = readFileSync(args[1], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const Ks = [3, 5, 10];
const acc = { en: {}, ko: {} }; let n = 0; const detail = [];
for (const s of samples) {
  const paper = papers.get(s.paper_id); const q = paper.questions.find((x) => x.qid === s.qid);
  const kept = paper.chunks.filter((c) => norm(c.text).length >= 50);
  const key = createHash("sha1").update(paper.paper_id + "|" + kept.map((c) => c.chunk_id + c.text.length).join(",")).digest("hex");
  const path = `${cacheDir}/${key}.json`; if (!existsSync(path)) continue;
  const vecs = JSON.parse(readFileSync(path, "utf8"));
  const usable = q.annotations.filter((a) => !a.unanswerable && a.evidence_ids.length);
  const goldAll = goldMode === "union" ? [...new Set(usable.flatMap((a) => a.evidence_ids))] : usable[0].evidence_ids;
  const ids = new Set(kept.map((c) => c.chunk_id)); const gold = new Set(goldAll.filter((i) => ids.has(i)));
  if (!gold.size) continue; n++;
  const row = { q: s.en };
  for (const [lang, text] of [["en", s.en], ["ko", s.ko]]) {
    const [v] = await embed(["query: " + text]);
    const rank = kept.map((c, j) => ({ id: c.chunk_id, s: dot(v, vecs[j]) })).sort((a, b) => b.s - a.s);
    for (const K of Ks) {
      const f = rank.slice(0, K).filter((r) => gold.has(r.id)).length;
      (acc[lang][K] ??= { rec: 0, hit: 0 });
      acc[lang][K].rec += f / gold.size; acc[lang][K].hit += f > 0 ? 1 : 0;
      if (K === 5) row[lang] = f;
    }
    row[lang + "Top1"] = +rank[0].s.toFixed(3);
  }
  detail.push(row);
}
console.log(`n=${n} (gold=${goldMode})`);
console.table(Ks.flatMap((K) => ["en", "ko"].map((l) => ({ K, 질의: l, recall: +(acc[l][K].rec / n).toFixed(3), "hit(≥1)": +(acc[l][K].hit / n).toFixed(3) }))));
const worse = detail.filter((d) => d.ko < d.en), better = detail.filter((d) => d.ko > d.en);
console.log(`K=5에서 한국어가 더 적게 잡음 ${worse.length}건, 더 많이 잡음 ${better.length}건`);
for (const d of worse) console.log(` ↓ ${d.q} (en ${d.en} → ko ${d.ko})`);
