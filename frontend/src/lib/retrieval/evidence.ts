import { chunkKey, type RetrievedContext } from "./types.ts";
import { printedReferenceNumber } from "../hopper/references/referenceLabel.ts";

/**
 * 근거 chunk가 인용한 참고문헌 한 건(UI용). 근거를 만들 때의 서지정보 스냅샷이다.
 * 서버로 이미 나가는 서지정보(D-13)와 같은 범위이며, 새로 전송하는 값은 없다.
 */
export interface EvidenceReference {
  /** 그 논문의 references 키. */
  refKey: string;
  /** 논문이 붙인 참고문헌 번호(예: "23"). 본문의 "[23]"과 맞춰 보는 값이며, 번호 방식이 아니면 생략한다. */
  number?: string;
  /** 제목. 파싱하지 못했으면 원문 참고문헌 텍스트 앞부분. */
  title: string;
  /** 저자(앞 3명까지). */
  authors: string[];
  year?: string;
  /** 논문으로 이동할 수 있는 http(s) 링크(DOI·arXiv·OpenAlex). 아직 모르면 없다. */
  link?: string;
}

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
  /** 이 근거 chunk가 인용한 문헌. 인용이 없거나 정보가 없으면 생략한다(레거시 파서 기록은 "정보 없음"). */
  references?: EvidenceReference[];
}

/** 근거 한 건에 싣는 인용 문헌의 최대 개수. 한 문단이 수십 건을 인용하는 경우를 대비한 화면·저장 상한이다. */
export const MAX_EVIDENCE_REFERENCES = 12;
const REFERENCE_TITLE_CHARS = 160;
const REFERENCE_AUTHORS = 3;

export const EVIDENCE_PREVIEW_CHARS = 240;

function makePreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= EVIDENCE_PREVIEW_CHARS) return flat;
  return `${flat.slice(0, EVIDENCE_PREVIEW_CHARS).trimEnd()}…`;
}

/**
 * 검색 결과를 UI용 근거 목록으로 바꾼다. 검색 결과의 순서와 rank를 유지한다.
 * `evidenceIds`는 chunkKey(`paperId#chunkId`) → 서버로 보낸 근거 ID이며, 여기에 없는 chunk(전송하지 않은 것)는 제외한다.
 * `referencesByPaper`가 있으면 chunk가 인용한 문헌을 근거에 함께 싣는다.
 */
export function toEvidenceItems(
  contexts: RetrievedContext[],
  titles: ReadonlyMap<string, string | undefined>,
  evidenceIds: ReadonlyMap<string, string>,
  referencesByPaper?: ReadonlyMap<string, Readonly<Record<string, ReferenceSource>>>
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  for (const c of contexts) {
    const evidenceId = evidenceIds.get(chunkKey(c));
    if (!evidenceId) continue;
    const references = buildEvidenceReferences(c.referenceIds ?? [], referencesByPaper?.get(c.paperId));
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
      ...(references.length > 0 ? { references } : {}),
    });
  }
  return items;
}

/** 참고문헌 항목에서 evidence에 필요한 필드만 읽는다(ReferenceItem의 부분집합). */
export interface ReferenceSource {
  title: string | null;
  authors: string[];
  year: string | null;
  rawText: string;
  externalLink: string | null;
  /** 논문이 붙인 번호 표기(예: "[23]"). */
  label?: string | null;
}

/** http(s) 링크만 허용한다. 저장소에서 복원한 값을 열 때 javascript: 같은 스킴이 섞이지 않게 한다. */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * chunk의 referenceIds를 참고문헌 서지정보로 푼다. 순서를 유지하고, 해당 논문의 references에 없는 키는 건너뛴다.
 * 결과가 없으면 빈 배열이다.
 */
export function buildEvidenceReferences(
  referenceIds: readonly string[],
  references: Readonly<Record<string, ReferenceSource>> | undefined
): EvidenceReference[] {
  if (!references) return [];
  const out: EvidenceReference[] = [];
  for (const refKey of referenceIds) {
    const ref = references[refKey];
    if (!ref) continue;
    const flat = (ref.title || ref.rawText || "").replace(/\s+/g, " ").trim();
    if (!flat) continue;
    const number = printedReferenceNumber(ref.label);
    out.push({
      refKey,
      ...(number ? { number } : {}),
      title: flat.length > REFERENCE_TITLE_CHARS ? `${flat.slice(0, REFERENCE_TITLE_CHARS).trimEnd()}…` : flat,
      authors: (ref.authors ?? []).slice(0, REFERENCE_AUTHORS),
      ...(ref.year ? { year: ref.year } : {}),
      ...(isHttpUrl(ref.externalLink) ? { link: ref.externalLink } : {}),
    });
    if (out.length >= MAX_EVIDENCE_REFERENCES) break;
  }
  return out;
}

/**
 * 인용 문헌을 여는 주소. 링크를 알면 그 링크(direct), 모르면 arXiv 제목 검색(search)이다.
 * search는 제목을 arXiv로 보내는 새 탭 이동이며, 사용자가 클릭했을 때만 일어난다.
 */
export function referenceOpenTarget(
  ref: Pick<EvidenceReference, "title" | "link">
): { href: string; kind: "direct" | "search" } | null {
  if (isHttpUrl(ref.link)) return { href: ref.link, kind: "direct" };
  const title = ref.title.replace(/…$/, "").trim();
  if (title.length < 8) return null;
  return {
    href: `https://arxiv.org/search/?searchtype=title&query=${encodeURIComponent(title)}`,
    kind: "search",
  };
}
