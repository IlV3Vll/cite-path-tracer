/*
 * 논문 캐시 만료(TTL). 순수 함수만 둔다(IndexedDB 의존 없음). 실제 삭제는 globalPaperCache.removeExpiredPapers가 한다.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 마지막 방문 뒤 이 기간이 지나면 캐시된 논문(본문 chunk, 인용 위치, 참고문헌)과 그 임베딩을 지운다.
 * 30일은 임시 값이며 근거 있는 튜닝이 아니다. 지워도 논문 페이지를 다시 열면 다시 파싱·임베딩한다.
 */
export const PAPER_CACHE_TTL_DAYS = 30;
export const PAPER_CACHE_TTL_MS = PAPER_CACHE_TTL_DAYS * DAY_MS;

export interface PaperExpiryMeta {
  paperId: string;
  lastVisitedAt?: number;
  parsedAt?: number;
}

/** 마지막 방문 시각. 없으면 parsedAt, 둘 다 없으면 알 수 없다(undefined). */
export function lastVisitOf(meta: PaperExpiryMeta): number | undefined {
  const at = meta.lastVisitedAt ?? meta.parsedAt;
  return typeof at === "number" && Number.isFinite(at) ? at : undefined;
}

/**
 * 만료 여부. 보호 대상(지금 Trail에 있는 논문)은 만료되지 않는다.
 * 방문 시각을 알 수 없는 레코드는 지우지 않는다(잘못 지우는 쪽이 더 나쁘다).
 */
export function isExpiredPaper(
  meta: PaperExpiryMeta,
  now: number,
  ttlMs: number,
  protectedIds: ReadonlySet<string> = new Set()
): boolean {
  if (protectedIds.has(meta.paperId)) return false;
  const at = lastVisitOf(meta);
  if (at === undefined) return false;
  return now - at > ttlMs;
}
