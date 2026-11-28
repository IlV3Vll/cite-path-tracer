/**
 * 질문 유형 판별 1차 확인: e5 임베딩 + 유형 중심점(centroid) 최근접 분류.
 *
 *   node run_router_prototypes.mjs data/queries_ai_draft.jsonl
 *
 * dev 분할로 중심점을 만들고 test 분할에서만 평가한다. 질문은 AI 초안이며 사람이 검수하지 않았다(reviewed=false).
 * 같은 작성자가 쓴 문체가 균질해 결과가 낙관적일 수 있다. 3분류: none(검색 불필요) / global(논문 전체) / local(국소).
 * kNN(k=3)도 함께 본다. 점수 임계값은 쓰지 않는다.
 */
import { readFileSync } from "node:fs";
import { pipeline, env } from "../../../extension/node_modules/@huggingface/transformers/src/transformers.js";

env.allowRemoteModels = false;
env.localModelPath = new URL("../../../extension/public/models/", import.meta.url).pathname;
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8", device: "cpu" });
const embed = async (texts) => (await extractor(texts.map((t) => "query: " + t), { pooling: "mean", normalize: true })).tolist();
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

const rows = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const label = (q) => {
  if (q.label) return q.label; // v2 질문은 정답을 직접 가진다
  if (["chitchat", "meta", "offtopic"].includes(q.type)) return "none";
  if (q.type === "global") return "global";
  if (q.type === "mixed") return q.intent; // 인사 + 실질 질문 → 실질 질문의 유형
  return "local"; // local, adjacent_unanswerable
};
const vecs = await embed(rows.map((r) => r.text));
rows.forEach((r, i) => { r.y = label(r); r.v = vecs[i]; });
// 정답이 정책 결정에 달린 질문(ambiguous)은 학습·채점에서 빼고 예측만 따로 본다.
// multi(검색 단위가 둘 이상인 복합 질문)도 단일 라벨로 채점하지 않는다. 질문을 부분으로 나눈 뒤 라우팅하는 것이 전제다.
const ambiguous = rows.filter((r) => r.ambiguous || r.multi);
const scored = rows.filter((r) => !r.ambiguous && !r.multi);
const dev = scored.filter((r) => r.split === "dev");
const test = scored.filter((r) => r.split === "test");
const classes = ["none", "global", "local"];

const centroid = classes.map((c) => {
  const m = dev.filter((r) => r.y === c).map((r) => r.v);
  const mean = m[0].map((_, j) => m.reduce((s, v) => s + v[j], 0) / m.length);
  const n = Math.sqrt(dot(mean, mean));
  return mean.map((x) => x / n);
});
const predCentroid = (r) => classes[centroid.map((c) => dot(c, r.v)).reduce((bi, s, i, a) => (s > a[bi] ? i : bi), 0)];
const predKnn = (r, k = 3) => {
  const nb = dev.map((d) => ({ y: d.y, s: dot(d.v, r.v) })).sort((a, b) => b.s - a.s).slice(0, k);
  const votes = {};
  for (const n of nb) votes[n.y] = (votes[n.y] ?? 0) + 1;
  return Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
};

for (const [name, pred] of [["centroid", predCentroid], ["kNN(k=3)", predKnn]]) {
  const conf = Object.fromEntries(classes.map((a) => [a, Object.fromEntries(classes.map((b) => [b, 0]))]));
  const errors = [];
  for (const r of test) {
    const p = pred(r);
    conf[r.y][p]++;
    if (p !== r.y) errors.push(`${r.id} "${r.text}" 정답=${r.y} 예측=${p}`);
  }
  const acc = test.filter((r) => pred(r) === r.y).length / test.length;
  // 근거가 필요한 질문(global/local)을 none으로 잘못 보내는 비율 = 검색을 건너뛰는 오류(비용이 큼)
  const need = test.filter((r) => r.y !== "none");
  const skipped = need.filter((r) => pred(r) === "none").length;
  console.log(`\n[${name}] test n=${test.length} accuracy=${acc.toFixed(3)} | 근거 필요 질문을 none으로 보낸 비율=${skipped}/${need.length}`);
  console.table(conf);
  if (errors.length) console.log(errors.join("\n"));
  // 부분집합별 정확도: 한영 혼용 / 직전 대화 의존 / 경계 최소 쌍
  const subsets = { "한영 혼용": (r) => r.lang === "ko-en", "직전 대화 의존": (r) => r.needs_history, "경계(bl/fu)": (r) => /^(bl|fu)-/.test(r.id), "v2 mixed": (r) => r.id.startsWith("mx2-") };
  for (const [sn, f] of Object.entries(subsets)) {
    const sub = test.filter(f);
    if (sub.length) console.log(`  · ${sn}: ${sub.filter((r) => pred(r) === r.y).length}/${sub.length}`);
  }
}
console.log("\n[정답이 정책에 달렸거나 복합(multi)인 질문: 예측만 표시]");
for (const r of ambiguous) console.log(`${r.id} "${r.text}" 후보=${(r.label_candidates ?? r.labels ?? ["?"]).join("/")} centroid=${predCentroid(r)} kNN=${predKnn(r)}`);
console.log(`\ndev n=${dev.length}, test n=${test.length}; 정답 분포(test):`, Object.fromEntries(classes.map((c) => [c, test.filter((r) => r.y === c).length])));
