import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { CachedPaper } from "../types"; // 실제 types.ts 경로에 맞게 확인

const DB_NAME = "scholar_global_cache";
const STORE_NAME = "papers";

// 1. IndexedDB 스키마 인터페이스 정의
interface ScholarDB extends DBSchema {
  papers: {
    key: string;
    value: CachedPaper;
  };
}

let dbPromise: Promise<IDBPDatabase<ScholarDB>> | null = null;

export const getDB = () => {
  if (!dbPromise) {
    // 2. openDB에 제네릭 <ScholarDB> 전달
    dbPromise = openDB<ScholarDB>(DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "paperId" });
        }
      },
    });
  }
  return dbPromise;
};

export const globalPaperCache = {
  async getPaper(paperId: string): Promise<CachedPaper | undefined> {
    const db = await getDB();
    return db.get(STORE_NAME, paperId);
  },

  async setPaper(paper: CachedPaper): Promise<void> {
    const db = await getDB();
    await db.put(STORE_NAME, paper);
  },

  async getChunksForTrail(paperIds: string[]) {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);

    const papers = await Promise.all(paperIds.map((id) => store.get(id)));
    await tx.done;

    // 3. (p: CachedPaper | undefined)로 명시하여 암시적 any 에러 해결
    return papers
      .filter((p: CachedPaper | undefined): p is CachedPaper => Boolean(p))
      .flatMap((p) =>
        p.chunks.map((chunk) => ({
          ...chunk,
          paperId: p.paperId,
          paperTitle: p.title,
        }))
      );
  },
};