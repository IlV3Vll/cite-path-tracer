import { EMBEDDING_STORE, getDB } from "../store/globalPaperCache";
import type { EmbeddingBackend, EmbeddingRecord } from "./persistentEmbeddingStore.ts";

/**
 * IndexedDB(`scholar_global_cache`의 `embeddings` 스토어) 백엔드.
 * 임베딩은 논문 본문에서 다시 계산할 수 있는 파생 데이터라 읽기·쓰기 오류는 호출한 쪽(PersistentEmbeddingStore)이 삼키고 다시 계산한다.
 */
export const idbEmbeddingBackend: EmbeddingBackend = {
  async get(ids) {
    const db = await getDB();
    const tx = db.transaction(EMBEDDING_STORE, "readonly");
    const out = await Promise.all(ids.map((id) => tx.store.get(id)));
    await tx.done;
    return out as Array<EmbeddingRecord | undefined>;
  },

  async put(records) {
    if (records.length === 0) return;
    const db = await getDB();
    const tx = db.transaction(EMBEDDING_STORE, "readwrite");
    await Promise.all([...records.map((r) => tx.store.put(r)), tx.done]);
  },

  async deleteOtherNamespaces(keep) {
    const db = await getDB();
    const tx = db.transaction(EMBEDDING_STORE, "readwrite");
    const index = tx.store.index("byNamespace");
    let deleted = 0;
    let cursor = await index.openKeyCursor();
    while (cursor) {
      if (cursor.key !== keep) {
        await tx.store.delete(cursor.primaryKey);
        deleted++;
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    return deleted;
  },
};
