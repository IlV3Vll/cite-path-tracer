/**
 * Qasper JSONL에서 계획기 평가 입력을 만든다(모델·임베딩 불필요).
 *   node export_eval_inputs.mjs <qasper.jsonl> --out eval_inputs.jsonl
 * 단일 질문(kind: single)과 합성 복합 질문(kind: pair, "Q1 Also, Q2")을 first·union 두 정답 기준의 합집합으로 내보낸다.
 * key는 텍스트 해시다. 같은 텍스트는 한 번만 계획을 만든다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { keptChunks, pairQuestions, questionsWithGold, textKey } from "./qasper_eval_common.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const out = opt("out", "eval_inputs.jsonl");
const papers = readFileSync(args[0], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const rows = new Map();
for (const paper of papers) {
  const kept = keptChunks(paper);
  const keptIds = new Set(kept.map((c) => c.chunk_id));
  for (const mode of ["first", "union"]) {
    const qs = questionsWithGold(paper, keptIds, mode);
    for (const q of qs) rows.set(textKey(q.raw), { key: textKey(q.raw), kind: "single", text: q.raw });
    for (const p of pairQuestions(qs)) rows.set(textKey(p.text), { key: textKey(p.text), kind: "pair", text: p.text });
  }
}
writeFileSync(out, [...rows.values()].map((r) => JSON.stringify(r)).join("\n") + "\n");
const count = (k) => [...rows.values()].filter((r) => r.kind === k).length;
console.log(`${out}: 단일 ${count("single")}개, 복합 ${count("pair")}개`);
