/*
 * RQ2 입력 생성 (LLM 호출 없음). 조건별 `/v1/chat` 요청 본문을 제품 buildChatPayload로 만든다.
 *
 *   A0: 현재 논문의 인용 chunk(오라클: 문항의 gold_current)만, referenceIds를 비워 서지정보 블록이 없다.
 *   A : 같은 chunk, 제품과 같이 referenceIds를 유지해 "이 chunk가 인용한 문헌(서지정보)"(제목·저자·라벨)가 붙는다.
 *   B : A + 인용 대상 논문의 abstract 섹션 chunk 전부. 제품에서는 서버 쪽 초록 데이터가 없어 쓸 수 없고 오프라인 참고 조건이다.
 *   C : A + 인용 대상 논문에서 인용 맥락 문장으로 검색한 상위 5 chunk(.work/rq2_c_results_ctx.json, rq2_c_retrieval.mjs --mode ctx).
 *       "인용 관계 정보를 검색에 쓴다"는 점에서 보류 중인 C 제품 적용과 겹친다. 질의 변경 이유는 KI-35 이후 승인 기록(08 문서) 참고.
 *   CO: A + 인용 대상 논문의 Gold chunk(gold_cited)를 직접 넣은 오라클. 검색 실패와 모델의 활용 능력을 분리하는 상한 조건이며 제품에서 만들 수 없다.
 * paperId는 제품과 같은 canonical arXiv ID(corpus.json)로 쓴다.
 * 출력: .work/rq2_inputs.json { meta, items: [{ key, id, cond, payload, evidenceChars, evidenceKeys }] }, key = `${id}|${cond}`
 * 사용: node rq2_inputs.mjs [--c-results .work/rq2_c_results_ctx.json]   (Node 22+, .work/parsed 필요)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildChatPayload } from "../../../frontend/src/lib/chat/chatPayload.ts";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const e3 = (p) => fileURLToPath(new URL(`../../e3-relation/${p}`, import.meta.url)); // 공용 데이터(.work, corpus.json)는 e3-relation에 있다
export const CONDS = ["A0", "A", "B", "C", "CO"];

export function loadCorpus() {
  const pmap = Object.fromEntries(JSON.parse(readFileSync(e3("data/corpus.json"), "utf8")).papers.map((p) => [p.key, p.arxivId]));
  const chunks = new Map(); // `${key}:${chunkId}` -> chunk
  const abstractKeys = new Map(); // key -> [chunk key...]
  const refs = new Map(); // arXiv id -> references
  for (const key of Object.keys(pmap)) {
    const d = JSON.parse(readFileSync(e3(`.work/parsed/${key}.json`), "utf8"));
    refs.set(pmap[key], d.references ?? {});
    abstractKeys.set(key, []);
    for (const s of d.sections) for (const p of s.paragraphs) {
      const k = `${key}:${p.chunkId}`;
      chunks.set(k, { paperId: pmap[key], chunkId: p.chunkId, text: p.text, sectionHeading: s.heading, referenceIds: p.referenceIds ?? [] });
      if (p.chunkId.startsWith("abstract")) abstractKeys.get(key).push(k);
    }
  }
  return { pmap, chunks, abstractKeys, refs };
}

export function evidenceKeysFor(q, cond, cRows) {
  const cur = q.gold_current.map((c) => `${q.citing}:${c}`);
  if (cond === "A0" || cond === "A") return cur;
  if (cond === "B") return [...cur, ...cRows.__abstract(q.cited)];
  if (cond === "CO") return [...cur, ...q.gold_cited.map((c) => `${q.cited}:${c}`)];
  if (cond === "C") {
    const row = cRows.byId[q.id];
    if (!row) throw new Error(`C 검색 결과 없음: ${q.id}`);
    return [...cur, ...row.top];
  }
  throw new Error(cond);
}

export function buildItems(questions, cRows, corpus) {
  const { chunks, refs, abstractKeys } = corpus;
  cRows.__abstract = (cited) => {
    const ks = abstractKeys.get(cited);
    if (!ks.length) throw new Error(`abstract chunk 없음: ${cited}`);
    return ks;
  };
  const items = [];
  for (const q of questions) {
    for (const cond of CONDS) {
      const keys = evidenceKeysFor(q, cond, cRows);
      const contexts = keys.map((k, i) => {
        const c = chunks.get(k);
        if (!c) throw new Error(`chunk 없음: ${k}`);
        // A0는 현재 논문 chunk의 인용 표지만 지운다(서지정보 블록 없음). 인용 대상 논문 chunk는 어느 조건이든 그대로다.
        const strip = cond === "A0" && k.startsWith(`${q.citing}:`);
        return { ...c, referenceIds: strip ? [] : c.referenceIds, score: 0, rank: i + 1 };
      });
      const payload = buildChatPayload({ conversationId: `rq2-${q.id}-${cond}`, question: q.question, turn: 1, contexts, referencesByPaper: refs });
      items.push({ key: `${q.id}|${cond}`, id: q.id, cond, payload, evidenceKeys: keys, evidenceChars: payload.evidence.reduce((n, e) => n + e.text.length, 0) });
    }
  }
  return items;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const qFile = JSON.parse(readFileSync(here("data/rq2_questions.json"), "utf8"));
  const ai = process.argv.indexOf("--c-results");
  const cPath = ai >= 0 ? process.argv[ai + 1] : ".work/rq2_c_results_ctx.json";
  const c = JSON.parse(readFileSync(e3(cPath), "utf8"));
  if (c.meta.mode !== "ctx") console.warn(`경고: C 검색 모드가 ctx가 아니다(${c.meta.mode})`);
  const cRows = { byId: Object.fromEntries(c.rows.map((r) => [r.id, r])) };
  const corpus = loadCorpus();
  // 문항의 citing/cited는 corpus 키(CoT 등). 위 chunk 키와 같다.
  const items = buildItems(qFile.questions, cRows, corpus);
  const out = { meta: { questionsVersion: qFile.version, cK: c.meta.k, cMode: c.meta.mode, cResults: cPath, paperIdMap: corpus.pmap, count: items.length, note: "LLM 호출 없음. 제품 buildChatPayload로 만든 /v1/chat 요청 본문. 오라클: 현재 논문 인용 chunk 고정" }, items };
  writeFileSync(e3(".work/rq2_inputs.json"), JSON.stringify(out));
  const by = {};
  for (const it of items) (by[it.cond] ??= []).push(it);
  console.log(`rq2_inputs: ${items.length}개 (문항 ${qFile.questions.length} × ${CONDS.length}조건)`);
  for (const cond of CONDS) {
    const a = by[cond];
    const ch = a.map((x) => x.evidenceChars).sort((x, y) => x - y);
    const nref = a.map((x) => x.payload.references.length);
    console.log(`${cond.padEnd(2)} 근거 ${a.map((x) => x.payload.evidence.length).join(",")}  글자 중앙값 ${ch[Math.floor(ch.length / 2)]} 최대 ${ch[ch.length - 1]}  references 수 ${nref.join(",")}`);
  }
}
