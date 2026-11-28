import { TRAIL_STORE, getDB } from "../store/globalPaperCache";
import type { TrailBackend, TrailRecord } from "./trailStore.ts";

/**
 * IndexedDB(`scholar_global_cache`의 `trails` 스토어) 백엔드.
 * 임베딩 캐시와 달리 Trail은 다시 계산할 수 없는 사용자 데이터라, 쓰기 오류는 삼키지 않고 호출한 쪽이 처리한다.
 */
export const idbTrailBackend: TrailBackend = {
  async put(record: TrailRecord) {
    const db = await getDB();
    await db.put(TRAIL_STORE, record);
  },

  async latest(limit: number) {
    const db = await getDB();
    const tx = db.transaction(TRAIL_STORE, "readonly");
    const out: unknown[] = [];
    let cursor = await tx.store.index("byUpdatedAt").openCursor(null, "prev");
    while (cursor && out.length < limit) {
      out.push(cursor.value);
      cursor = await cursor.continue();
    }
    await tx.done;
    return out;
  },

  async get(id: string) {
    const db = await getDB();
    return db.get(TRAIL_STORE, id);
  },

  async delete(id: string) {
    const db = await getDB();
    await db.delete(TRAIL_STORE, id);
  },

  async listSince(since: number) {
    const db = await getDB();
    if (since <= 0) return db.getAll(TRAIL_STORE);
    return db.getAllFromIndex(TRAIL_STORE, "byUpdatedAt", IDBKeyRange.lowerBound(since));
  },

  async deleteSince(since: number) {
    const db = await getDB();
    const tx = db.transaction(TRAIL_STORE, "readwrite");
    // 전체는 인덱스에 키가 없는(손상된) 레코드까지 비운다.
    if (since <= 0) {
      const count = await tx.store.count();
      await tx.store.clear();
      await tx.done;
      return count;
    }
    let removed = 0;
    let cursor = await tx.store.index("byUpdatedAt").openCursor(IDBKeyRange.lowerBound(since));
    while (cursor) {
      await cursor.delete();
      removed++;
      cursor = await cursor.continue();
    }
    await tx.done;
    return removed;
  },
};
