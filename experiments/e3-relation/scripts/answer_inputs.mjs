/*
 * E3 답변 단계 입력 생성 (LLM 호출 없음).
 *
 * 제품 경로 측정 결과(.work/product_results.json, product_browser.mjs)의 A·B 상위 5개 chunk를 제품의
 * buildChatPayload(extension/src/lib/chat/chatPayload.ts)로 `/v1/chat` 요청 본문으로 만든다.
 * 같은 근거가 서버로 갔을 때의 요청이며 서버로 보내지 않는 필드(점수, rawText, URL 등)는 들어가지 않는다.
 *
 * 출력: .work/answer_inputs.json
 *   { meta, items: [{ key, id, stratum, trail, cond, payload, goldInEvidence, evidenceChars }] }
 *   key = `${id}|${trail}|${cond}`. A는 Trail과 무관(현재 논문만)이라 D0·D3의 A 입력은 같다(둘 다 남기고 key로 구분).
 *
 * goldInEvidence: 근거 안에 Gold가 있는지(검색 단계 hit과 같은 규칙, 결정적). S4는 그룹마다 하나씩.
 *   S5는 Gold가 없어 null.
 *
 * 사용: node scripts/answer_inputs.mjs [--results .work/product_results.json]
 * 요구: Node 22+(.ts 직접 import), .work/parsed/*.json(parse_html.mjs 출력)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildChatPayload } from "../../../extension/src/lib/chat/chatPayload.ts";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const common = (p) => fileURLToPath(new URL(`../../common/${p}`, import.meta.url)); // 공용 데이터(코퍼스, 질문, 파싱 결과)
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };

const results = JSON.parse(readFileSync(here(opt("results", ".work/product_results.json")), "utf8"));
const qFile = JSON.parse(readFileSync(common("data/questions_draft3.json"), "utf8"));
const questions = new Map(qFile.questions.map((q) => [q.id, q]));

// chunk와 참고문헌 로드. 키는 `paper:chunkId`(product_results의 표기와 같다).
const chunkByKey = new Map();
const refsByPaper = new Map();
for (const paper of ["CoT", "ZSR", "SC", "Demo", "STaR", "L2M", "AutoCoT", "Cplx"]) {
  const d = JSON.parse(readFileSync(common(`.work/parsed/${paper}.json`), "utf8"));
  refsByPaper.set(paper, d.references ?? {});
  for (const s of d.sections) {
    for (const p of s.paragraphs) {
      chunkByKey.set(`${paper}:${p.chunkId}`, { paperId: paper, chunkId: p.chunkId, text: p.text, sectionHeading: s.heading, referenceIds: p.referenceIds ?? [] });
    }
  }
}

function goldIn(q, keys) {
  const set = new Set(keys);
  const groups = q.gold_groups ?? (q.gold_rule === "all" ? q.gold.map((g) => [g]) : q.gold.length ? [q.gold] : []);
  if (groups.length === 0) return null;
  return groups.every((grp) => grp.some((g) => set.has(`${g.paper}:${g.chunkId}`)));
}

const items = [];
for (const row of results.rows) {
  const q = questions.get(row.id);
  if (!q) throw new Error(`질문 없음: ${row.id}`);
  for (const cond of ["A", "B"]) {
    const keys = row[cond];
    const contexts = keys.map((k, i) => {
      const c = chunkByKey.get(k);
      if (!c) throw new Error(`chunk 없음: ${k}`);
      return { ...c, score: 0, rank: i + 1 };
    });
    const payload = buildChatPayload({
      conversationId: `e3-${row.id}-${row.trail}-${cond}`,
      question: q.question,
      turn: 1,
      contexts,
      referencesByPaper: refsByPaper,
    });
    items.push({
      key: `${row.id}|${row.trail}|${cond}`,
      id: row.id,
      stratum: row.stratum,
      trail: row.trail,
      cond,
      payload,
      goldInEvidence: goldIn(q, keys),
      evidenceChars: payload.evidence.reduce((n, e) => n + e.text.length, 0),
    });
  }
}

const out = { meta: { source: opt("results", ".work/product_results.json"), questionsVersion: qFile.version, count: items.length, note: "LLM 호출 없음. 제품 buildChatPayload로 만든 /v1/chat 요청 본문" }, items };
writeFileSync(here(".work/answer_inputs.json"), JSON.stringify(out));

// 요약: 층·조건별 Gold 포함 문항 수와 근거 글자 수
const sum = new Map();
for (const it of items) {
  if (it.trail !== "D0" && it.stratum !== "S5") continue; // 요약은 D0(S5는 D3)만
  const k = `${it.stratum} ${it.cond}`;
  const s = sum.get(k) ?? { n: 0, gold: 0, chars: [] };
  s.n++; if (it.goldInEvidence) s.gold++; s.chars.push(it.evidenceChars);
  sum.set(k, s);
}
console.log(`answer_inputs: ${items.length}개 (질문 ${results.rows.length}행 × A·B)`);
for (const [k, s] of [...sum].sort()) {
  const c = s.chars.sort((a, b) => a - b);
  console.log(`${k}  n=${s.n}  Gold 포함 ${k.startsWith('S5') ? '해당 없음' : s.gold}  근거 글자 중앙값 ${c[Math.floor(c.length / 2)]} 최대 ${c[c.length - 1]}`);
}
