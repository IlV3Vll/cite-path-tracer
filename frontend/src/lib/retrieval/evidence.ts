import { chunkKey, type RetrievedContext } from "./types.ts";

/** 사용자에게 보여 주는 검색 근거 한 건. 원문 위치(paperId, chunkId)를 유지해 출처를 추적할 수 있게 한다. */
export interface EvidenceItem {
  /** 서버로 보낸 근거 ID(`T{순번}E{번호}`). 답변의 `[근거ID]` 표시와 이어진다. */
  evidenceId: string;
  paperId: string;
  /** 논문 제목. 알 수 없으면 paperId를 쓴다. */
  paperTitle: string;
  chunkId: string;
  sectionHeading?: string;
  rank: number;
  /** 검색 전략의 점수. 전략마다 의미가 달라 절대 임계값으로 쓰지 않는다. */
  score: number;
  /** 본문 앞부분. 전체 본문은 UI에 싣지 않는다. */
  preview: string;
  /** 검색 점수가 아니라 규칙으로 붙인 근거면 그 출처(초록). 이때 score는 표시하지 않는다. */
  source?: "abstract";
}

export const EVIDENCE_PREVIEW_CHARS = 240;

function makePreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= EVIDENCE_PREVIEW_CHARS) return flat;
  return `${flat.slice(0, EVIDENCE_PREVIEW_CHARS).trimEnd()}…`;
}

/**
 * 검색 결과를 UI용 근거 목록으로 바꾼다. 검색 결과의 순서와 rank를 유지한다.
 * `evidenceIds`는 chunkKey(`paperId#chunkId`) → 서버로 보낸 근거 ID이며, 여기에 없는 chunk(전송하지 않은 것)는 제외한다.
 */
export function toEvidenceItems(
  contexts: RetrievedContext[],
  titles: ReadonlyMap<string, string | undefined>,
  evidenceIds: ReadonlyMap<string, string>
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  for (const c of contexts) {
    const evidenceId = evidenceIds.get(chunkKey(c));
    if (!evidenceId) continue;
    items.push({
      evidenceId,
      paperId: c.paperId,
      paperTitle: titles.get(c.paperId) || c.paperId,
      chunkId: c.chunkId,
      sectionHeading: c.sectionHeading,
      rank: c.rank,
      score: c.score,
      preview: makePreview(c.text),
      ...(c.source ? { source: c.source } : {}),
    });
  }
  return items;
}
