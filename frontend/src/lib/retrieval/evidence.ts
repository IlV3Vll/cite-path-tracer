import { chunkKey, type RetrievedContext } from "./types.ts";
import { printedReferenceNumber } from "../hopper/references/referenceLabel.ts";
import { canonicalArxivId } from "../ids/arxivId.ts";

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
  /**
   * 인용 문헌의 arXiv ID(버전 제거). 참고문헌의 arxivId 또는 arXiv 링크에서 얻은 값이며, 모르면 없다.
   * Trail 포함 여부는 이 값으로만 판정한다(제목 비교는 하지 않는다). 포함 여부 자체는 질문 시점의 스냅샷으로 저장하지 않고
   * 화면을 그릴 때 현재 Trail과 비교한다.
   */
  arxivId?: string;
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
  /** 참고문헌의 arXiv ID. ReferenceItem에는 있고, 없으면 externalLink에서 찾는다. */
  arxivId?: string | null;
}

const ARXIV_NEW_ID_ONLY = /^\d{4}\.\d{4,5}$/;
const ARXIV_LINK_ID = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|html|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?(?:[/?#]|$)/i;

/** 인용 문헌의 arXiv ID(버전 제거). 신형 ID만 인정하고, 알 수 없으면 undefined다. */
export function referenceArxivId(ref: { arxivId?: string | null; externalLink?: string | null }): string | undefined {
  if (typeof ref.arxivId === "string") {
    const id = canonicalArxivId(ref.arxivId);
    if (ARXIV_NEW_ID_ONLY.test(id)) return id;
  }
  if (typeof ref.externalLink === "string") {
    const m = ref.externalLink.trim().match(ARXIV_LINK_ID);
    if (m) return m[1];
  }
  return undefined;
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
    const arxivId = referenceArxivId(ref);
    out.push({
      refKey,
      ...(number ? { number } : {}),
      title: flat.length > REFERENCE_TITLE_CHARS ? `${flat.slice(0, REFERENCE_TITLE_CHARS).trimEnd()}…` : flat,
      authors: (ref.authors ?? []).slice(0, REFERENCE_AUTHORS),
      ...(ref.year ? { year: ref.year } : {}),
      ...(isHttpUrl(ref.externalLink) ? { link: ref.externalLink } : {}),
      ...(arxivId ? { arxivId } : {}),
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

/**
 * 인용 문헌이 현재 Trail에 있는지. arXiv ID를 아는 경우에만 판정하고(in/out), 모르면 unknown이다.
 * unknown을 "Trail에 없음"으로 취급하지 않는다(제목 비교는 하지 않으므로, ID를 모르는 문헌은 Trail에 있어도 알 수 없다).
 */
export function referenceTrailStatus(
  ref: Pick<EvidenceReference, "arxivId">,
  trailPaperIds: ReadonlySet<string>
): "in" | "out" | "unknown" {
  if (!ref.arxivId) return "unknown";
  return trailPaperIds.has(ref.arxivId) ? "in" : "out";
}

/** 답변 말미에 보이는 "Trail에 추가할 후보"의 최대 개수. 점수·임계값 없이 근거 순서대로 자른 값이다(D-7의 점수 산출은 OPEN). */
export const MAX_TRAIL_SUGGESTIONS = 3;

export interface TrailSuggestion {
  arxivId: string;
  title: string;
  year?: string;
  /** 열 주소. 참고문헌의 링크가 있으면 그것, 없으면 arXiv 초록 페이지. */
  href: string;
  /** 이 문헌을 인용한 근거 chunk 수. */
  citedBy: number;
}

/**
 * 근거가 인용한 문헌 중 현재 Trail에 없는 것(arXiv ID를 아는 것만)을 근거 순서대로 모은다. 같은 문헌은 한 번만 담는다.
 * 관련도 점수는 쓰지 않는다. 근거(rank) 순서와 인용한 chunk 수만 반영한다.
 */
export function missingTrailSuggestions(
  evidence: readonly EvidenceItem[],
  trailPaperIds: ReadonlySet<string>,
  max: number = MAX_TRAIL_SUGGESTIONS
): TrailSuggestion[] {
  const byId = new Map<string, TrailSuggestion>();
  for (const item of evidence) {
    for (const ref of item.references ?? []) {
      if (referenceTrailStatus(ref, trailPaperIds) !== "out" || !ref.arxivId) continue;
      const found = byId.get(ref.arxivId);
      if (found) {
        found.citedBy += 1;
        continue;
      }
      byId.set(ref.arxivId, {
        arxivId: ref.arxivId,
        title: ref.title,
        ...(ref.year ? { year: ref.year } : {}),
        href: isHttpUrl(ref.link) ? ref.link : `https://arxiv.org/abs/${ref.arxivId}`,
        citedBy: 1,
      });
    }
  }
  return [...byId.values()].slice(0, Math.max(0, max));
}
