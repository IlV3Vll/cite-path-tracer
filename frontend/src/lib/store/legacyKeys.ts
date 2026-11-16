/**
 * 구버전이 남긴 저장소 항목 판별(KI-12, KI-13). 부수효과 없는 순수 함수만 둔다.
 */

/** 버전 접미사가 붙은 신형 arXiv ID(`2401.12345v2`). paperId는 접미사 없이 쓰므로 이 키는 조회되지 않는다. */
const VERSIONED_ARXIV_KEY = /^\d{4}\.\d{4,5}v\d+$/i;

/** 구버전이 chrome.storage.local에 쓰던 Trail 세션 키(`trail_` 접두사). 현재 키(`citeTrailSession`)는 해당하지 않는다. */
const LEGACY_TRAIL_PREFIX = "trail_";

export function isLegacyVersionedPaperKey(key: string): boolean {
  return VERSIONED_ARXIV_KEY.test(key);
}

export function isLegacyTrailStorageKey(key: string): boolean {
  return key.startsWith(LEGACY_TRAIL_PREFIX);
}
