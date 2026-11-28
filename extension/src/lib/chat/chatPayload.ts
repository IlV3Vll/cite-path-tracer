import type { RetrievedContext } from "../retrieval/types.ts";
import type { ReferenceItem } from "../types";

/*
 * 생성 서버로 보내는 근거 payload (docs/02 §2.9 API 계약 v1, 결정 D-13).
 *
 * 보내는 것: 근거 chunk(evidenceId, paperId, chunkId, sectionHeading, text, referenceIds)와
 *   그 chunk가 인용한 참고문헌의 {paperId, refKey, label, title, authors, year}.
 * 보내지 않는 것: rawText, URL, DOI, 임베딩, 검색 점수, Trail 구조, 전체 본문, 논문 전체 참고문헌 목록.
 *
 * 순수 함수만 둔다(런타임 import 없음). 서버도 스키마 밖 필드를 거절하므로 필드를 추가하려면 승인과 계약 변경이 필요하다.
 */

/** 서버 스키마의 한도와 같은 값이다(server/app/schemas.py). 한쪽을 바꾸면 다른 쪽도 바꾼다. */
export const MAX_EVIDENCE = 10;
export const MAX_EVIDENCE_TEXT = 8000;
export const MAX_REFERENCE_IDS = 100;
export const MAX_AUTHORS = 50;
export const MAX_QUESTION = 2000;

export interface ChatEvidence {
  evidenceId: string;
  paperId: string;
  chunkId: string;
  sectionHeading?: string;
  text: string;
  referenceIds: string[];
}

export interface ChatReference {
  paperId: string;
  refKey: string;
  label: string | null;
  title: string | null;
  authors: string[];
  year: string | null;
}

export interface ChatPayload {
  conversationId: string;
  question: string;
  evidence: ChatEvidence[];
  references: ChatReference[];
}

/** 근거 ID는 `T{질문 순번}E{번호}`. 한 conversation 안에서 유일해야 한다. */
export function makeEvidenceId(turn: number, index: number): string {
  return `T${turn}E${index + 1}`;
}

/** 공백만 정리한다(줄바꿈·연속 공백 → 한 칸). 내용은 바꾸지 않는다. 한도를 넘으면 앞부분만 보낸다. */
export function cleanEvidenceText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_EVIDENCE_TEXT ? flat.slice(0, MAX_EVIDENCE_TEXT) : flat;
}

export interface BuildChatPayloadInput {
  conversationId: string;
  question: string;
  /** 이 conversation에서 몇 번째 질문인지(1부터). 근거 ID에 쓰인다. */
  turn: number;
  contexts: RetrievedContext[];
  /** paperId → 그 논문의 참고문헌(CachedPaper.references) */
  referencesByPaper: ReadonlyMap<string, Readonly<Record<string, ReferenceItem>>>;
}

export function buildChatPayload(input: BuildChatPayloadInput): ChatPayload {
  const { conversationId, turn, contexts, referencesByPaper } = input;
  const question = input.question.trim();
  if (!question) throw new Error("질문이 비어 있다");
  if (question.length > MAX_QUESTION) {
    throw new RangeError(`질문은 ${MAX_QUESTION}자 이하여야 한다`);
  }

  const usable = contexts.filter((c) => c.text.trim().length > 0).slice(0, MAX_EVIDENCE);
  if (usable.length === 0) throw new Error("전송할 근거가 없다");

  const evidence: ChatEvidence[] = usable.map((c, i) => {
    const item: ChatEvidence = {
      evidenceId: makeEvidenceId(turn, i),
      paperId: c.paperId,
      chunkId: c.chunkId,
      text: cleanEvidenceText(c.text),
      referenceIds: c.referenceIds.slice(0, MAX_REFERENCE_IDS),
    };
    if (c.sectionHeading) item.sectionHeading = c.sectionHeading;
    return item;
  });

  // 근거가 인용한 항목만, 한 번씩. 서지정보를 모르는 항목은 보내지 않는다(서버가 "서지정보 없음"으로 표시).
  const references: ChatReference[] = [];
  const seen = new Set<string>();
  for (const e of evidence) {
    const paperRefs = referencesByPaper.get(e.paperId);
    if (!paperRefs) continue;
    for (const key of e.referenceIds) {
      const pair = `${e.paperId}\u0000${key}`;
      const ref = paperRefs[key];
      if (!ref || seen.has(pair)) continue;
      seen.add(pair);
      references.push({
        paperId: e.paperId,
        refKey: key,
        label: ref.label || null,
        title: ref.title ?? null,
        authors: ref.authors.slice(0, MAX_AUTHORS),
        year: ref.year ?? null,
      });
    }
  }

  return { conversationId, question, evidence, references };
}
