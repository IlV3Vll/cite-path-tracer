/*
 * 답변 속 근거 표시(`[근거 T1E3]`)를 화면용 배지로 바꾸는 순수 로직.
 * 근거 ID(`T{순번}E{번호}`)는 서버 계약과 모델 프롬프트에서 쓰는 내부 식별자이고, 화면에는 번호만 보여 준다.
 * 브라우저·Svelte에 의존하지 않는다(Node 테스트 러너가 그대로 불러올 수 있게 런타임 import 없음).
 */

export interface TextSegment {
  kind: "text";
  text: string;
}

export interface CiteSegment {
  kind: "cite";
  /** 내부 근거 ID(예: `T1E3`). 화면에는 `evidenceNumber`만 보여 준다. */
  evidenceId: string;
}

export type CitationSegment = TextSegment | CiteSegment;

const ID = String.raw`T\d+E\d+`;
const SEPARATOR = String.raw`\s*[,，、]\s*(?:근거\s*)?`;
/** `[근거 T1E1]`, `[T1E1]`, `[근거 T1E1, T1E3]`을 모두 받는다. 그 밖의 대괄호(`[1]`, `[참고]`)는 건드리지 않는다. */
const CITATION_GROUP = new RegExp(String.raw`\[\s*(?:근거\s*)?(${ID}(?:${SEPARATOR}${ID})*)\s*\]`, "g");

/** 본문을 텍스트와 근거 표시로 나눈다. 그룹(`[근거 T1E1, T1E3]`)은 표시마다 하나씩 풀어 준다. 이어 붙이면 괄호 모양만 달라지고 글자는 보존된다. */
export function splitCitations(text: string): CitationSegment[] {
  const segments: CitationSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(CITATION_GROUP)) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ kind: "text", text: text.slice(last, start) });
    for (const id of match[1].match(new RegExp(ID, "g")) ?? []) {
      segments.push({ kind: "cite", evidenceId: id });
    }
    last = start + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/** 화면에 보이는 번호: `T1E3` → `3`. 형식을 모르면 ID를 그대로 돌려준다. */
export function evidenceNumber(evidenceId: string): string {
  return /E(\d+)$/.exec(evidenceId)?.[1] ?? evidenceId;
}

export interface ChunkLocation {
  /** arXiv HTML 섹션 요소의 id. 파서가 id 없는 섹션에 붙인 임시 값(`sec-N`)이면 null이다. */
  sectionId: string | null;
  /** 섹션 안에서 문단이면 비어 있지 않은 `p.ltx_p`의, 표이면 `figure.ltx_table`의 0부터 센 순번. */
  index: number;
  /** 표 chunk(`_t`)일 때만 "table"이다. 문단 chunk에는 이 필드가 없다. */
  kind?: "table";
}

/**
 * 파서가 만든 chunkId(문단 `{sectionId}_p{순번}`, 표 `{sectionId}_t{순번}`, arxivParser.ts)를 위치로 푼다.
 * 모양이 다르면 null이다. 섹션 id가 `sec-N`이면 DOM에서 찾을 수 없으므로 sectionId를 null로 둔다.
 */
export function parseChunkId(chunkId: string): ChunkLocation | null {
  const match = /^(.+)_([pt])(\d+)$/.exec(chunkId);
  if (!match) return null;
  const [, sectionId, marker, tail] = match;
  return {
    sectionId: /^sec-\d+$/.test(sectionId) ? null : sectionId,
    index: Number(tail),
    ...(marker === "t" ? { kind: "table" as const } : {}),
  };
}

/** 근거 한 건을 찾는 데 필요한 최소 정보(메시지 모델과 분리해 테스트하기 쉽게 한다). */
export interface EvidenceRef {
  evidenceId: string;
}

export interface MessageWithEvidence<T extends EvidenceRef> {
  id: string;
  evidence?: T[];
  evidenceSent?: boolean;
}

/**
 * 답변의 근거 표시가 가리키는 근거를 찾는다.
 * 같은 메시지의 근거를 먼저 보고, 없으면 다른 메시지에서 찾는다(이전 답변을 옮겨 적으며 남은 표시). 다른 메시지에서는
 * 서버로 실제 전송된 것을 우선하고 같은 ID면 더 나중 메시지를 쓴다. 요청이 나가기 전에 실패한 질문은 순번을 쓰지 않아
 * 다음 질문과 근거 ID가 겹칠 수 있기 때문이다. 못 찾으면 null이다.
 */
export function resolveEvidence<T extends EvidenceRef>(
  evidenceId: string,
  ownerMessageId: string,
  messages: readonly MessageWithEvidence<T>[]
): { messageId: string; item: T } | null {
  const own = messages.find((m) => m.id === ownerMessageId)?.evidence?.find((e) => e.evidenceId === evidenceId);
  if (own) return { messageId: ownerMessageId, item: own };
  let found: { messageId: string; item: T; sent: boolean } | null = null;
  for (const m of messages) {
    const item = m.evidence?.find((e) => e.evidenceId === evidenceId);
    if (!item) continue;
    const sent = m.evidenceSent === true;
    if (!found || sent || !found.sent) {
      if (found && found.sent && !sent) continue;
      found = { messageId: m.id, item, sent };
    }
  }
  return found ? { messageId: found.messageId, item: found.item } : null;
}
