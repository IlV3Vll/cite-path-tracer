/** export_eval_inputs.mjs와 run_planned.mjs가 같은 질문·짝을 쓰도록 모은 공용 함수(run_compound.mjs의 규칙과 동일). */
import { createHash } from "node:crypto";

export const norm = (s) => s.replace(/\s+/g, " ").trim();
export const textKey = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);
export const keptChunks = (paper, minChars = 50) => paper.chunks.filter((c) => norm(c.text).length >= minChars);

/** 정답 chunk가 있는 질문. goldMode: first(첫 답변 가능 주석) | union(주석자 합집합). */
export function questionsWithGold(paper, keptIds, goldMode) {
  const out = [];
  for (const q of paper.questions) {
    const usable = q.annotations.filter((a) => !a.unanswerable && a.evidence_ids.length > 0);
    if (!usable.length) continue;
    const goldAll = goldMode === "union" ? [...new Set(usable.flatMap((a) => a.evidence_ids))] : usable[0].evidence_ids;
    const gold = new Set(goldAll.filter((id) => keptIds.has(id)));
    if (gold.size) out.push({ qid: q.qid, raw: q.question, text: q.question.replace(/\?*$/, "?"), gold });
  }
  return out;
}

/** 같은 논문의 질문 둘씩 짝짓기. 정답 chunk가 겹치면 제외. */
export function pairQuestions(qs) {
  const pairs = [];
  for (let i = 0; i + 1 < qs.length; i += 2) {
    const [a, b] = [qs[i], qs[i + 1]];
    if ([...a.gold].some((id) => b.gold.has(id))) continue;
    pairs.push({ a, b, text: `${a.text} Also, ${b.text}` });
  }
  return pairs;
}

/**
 * 문서(chunk) 임베딩 입력. headingPrefix가 켜지면 섹션 제목을 본문 앞에 붙인다(제품은 지금 본문만 임베딩한다).
 * Qasper 섹션명은 "Method ::: Training Loss"처럼 계층이 ":::"로 이어져 있어 " > "로 바꾼다. 제목이 없으면 붙이지 않는다.
 */
export function passageText(chunk, headingPrefix = false) {
  const heading = headingPrefix ? norm(String(chunk.section ?? "").replace(/\s*:::\s*/g, " > ")) : "";
  return "passage: " + (heading ? `${heading}\n` : "") + chunk.text;
}
