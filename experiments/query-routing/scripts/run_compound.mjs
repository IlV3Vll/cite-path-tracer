/**
 * 한 메시지에 질문 둘이 들어올 때, 문장 전체를 하나의 질의로 검색하는 방식(joint)과
 * 질문별로 나눠 검색해 합치는 방식(split)을 같은 근거 개수(K) 예산에서 비교한다.
 *
 *   node run_compound.mjs <qasper.jsonl> [--gold first|union] [--cache dir]
 *
 * 같은 논문의 질문 두 개를 짝지어 "Q1 Also, Q2" 형태의 합성 복합 질문을 만든다(영어, 인위적).
 * 두 질문의 정답 chunk가 겹치면 짝에서 제외한다. split은 질문마다 K/2개씩 가져온다.
 * 질문을 나누는 단계(사람이 아닌 LLM 등)는 이상적으로 동작한다고 가정한 상한이다.
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const goldMode = opt("gold", "first");
const cacheDir = opt("cache", "cache");
env.allowRemoteModels = false;
env.localModelPath = new URL("../../../extension/public/models/", import.meta.url).pathname;
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const embed = async (t) => (await extractor(t, { pooling: "mean", normalize: true })).tolist();
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (s) => s.replace(/\s+/g, " ").trim();

const papers = readFileSync(args[0], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const res = {}; // key -> {both, r1, r2, n}
const add = (key, a, b) => {
  const r = (res[key] ??= { n: 0, both: 0, recall: 0 });
  r.n++; r.both += a.hit && b.hit ? 1 : 0; r.recall += (a.rec + b.rec) / 2;
};
let pairs = 0;
for (const paper of papers) {
  const kept = paper.chunks.filter((c) => norm(c.text).length >= 50);
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  const key = createHash("sha1").update(paper.paper_id + "|" + kept.map((c) => c.chunk_id + c.text.length).join(",")).digest("hex");
  const path = `${cacheDir}/${key}.json`;
  if (!existsSync(path)) continue; // 먼저 run_adaptive_k.mjs로 캐시를 만든다
  const vecs = JSON.parse(readFileSync(path, "utf8"));
  const qs = [];
  for (const q of paper.questions) {
    const usable = q.annotations.filter((a) => !a.unanswerable && a.evidence_ids.length > 0);
    if (!usable.length) continue;
    const goldAll = goldMode === "union" ? [...new Set(usable.flatMap((a) => a.evidence_ids))] : usable[0].evidence_ids;
    const gold = new Set(goldAll.filter((id) => keptIds.has(id)));
    if (gold.size) qs.push({ text: q.question.replace(/\?*$/, "?"), gold });
  }
  for (let i = 0; i + 1 < qs.length; i += 2) {
    const [a, b] = [qs[i], qs[i + 1]];
    if ([...a.gold].some((id) => b.gold.has(id))) continue;
    pairs++;
    const [va, vb, vj] = await embed(["query: " + a.text, "query: " + b.text, `query: ${a.text} Also, ${b.text}`]);
    const rank = (v) => kept.map((c, j) => ({ id: c.chunk_id, s: dot(v, vecs[j]) })).sort((x, y) => y.s - x.s).map((r) => r.id);
    const ra = rank(va), rb = rank(vb), rj = rank(vj);
    const score = (ids, g) => { const f = ids.filter((id) => g.has(id)).length; return { hit: f > 0, rec: f / g.size }; };
    for (const K of [6, 10]) {
      add(`K=${K} joint(전체를 한 질의로)`, score(rj.slice(0, K), a.gold), score(rj.slice(0, K), b.gold));
      const union = [...new Set([...ra.slice(0, K / 2), ...rb.slice(0, K / 2)])];
      add(`K=${K} split(질문별 K/2씩)`, score(union, a.gold), score(union, b.gold));
    }
    // 참고: 질문 하나씩 K개 전부 쓰는 경우(예산 2배)
    add(`K=6 단일 질문 각각 6개(예산 2배)`, score(ra.slice(0, 6), a.gold), score(rb.slice(0, 6), b.gold));
  }
}
console.log(`짝 ${pairs}개 (gold=${goldMode})`);
console.table(Object.entries(res).map(([k, r]) => ({ 방식: k, n: r.n, "두 질문 모두 적중(≥1)": +(r.both / r.n).toFixed(3), "평균 recall": +(r.recall / r.n).toFixed(3) })));
