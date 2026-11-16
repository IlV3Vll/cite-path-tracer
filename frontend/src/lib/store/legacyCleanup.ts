import { getDB } from "./globalPaperCache";
import { isLegacyTrailStorageKey, isLegacyVersionedPaperKey } from "./legacyKeys";

/** 한 번 실행했음을 기록하는 키. 정리 대상 접두사(`trail_`)와 겹치지 않는다. */
const DONE_FLAG = "legacyCacheCleanupV1";

export interface CleanupResult {
  /** 삭제한 IndexedDB `papers` 레코드 수(버전 접미사 키) */
  papers: number;
  /** 삭제한 chrome.storage.local 항목 수(`trail_*`) */
  trailKeys: number;
}

/**
 * 구버전이 남긴 고아 캐시를 지운다(사용자 승인 2026-11-16, KI-12 / KI-13).
 * - IndexedDB `papers`: 버전 접미사가 붙은 키의 레코드. 현재 코드는 접미사 없는 paperId로만 조회하므로 읽히지 않는다.
 *   논문을 다시 열면 정규 paperId로 새로 저장된다.
 * - chrome.storage.local: `trail_` 접두사 항목. 현재 코드는 쓰지도 읽지도 않는다.
 * 다른 항목은 건드리지 않는다. 성공하면 완료 표시를 남겨 다시 실행하지 않는다.
 */
export async function cleanupLegacyCache(): Promise<CleanupResult | null> {
  const storage = chrome?.storage?.local;
  if (!storage) {
    return null;
  }

  const flagged = await storage.get(DONE_FLAG);
  if (flagged[DONE_FLAG] === true) {
    return null;
  }

  const db = await getDB();
  const tx = db.transaction("papers", "readwrite");
  const keys = await tx.store.getAllKeys();
  const orphanKeys = keys.filter(isLegacyVersionedPaperKey);
  await Promise.all(orphanKeys.map((key) => tx.store.delete(key)));
  await tx.done;

  const all = await storage.get(null);
  const trailKeys = Object.keys(all).filter(isLegacyTrailStorageKey);
  if (trailKeys.length > 0) {
    await storage.remove(trailKeys);
  }

  await storage.set({ [DONE_FLAG]: true });
  return { papers: orphanKeys.length, trailKeys: trailKeys.length };
}
