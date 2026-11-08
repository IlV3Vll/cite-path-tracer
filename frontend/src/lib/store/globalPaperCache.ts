
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { CachedPaper, RefLinkRecord, ReferenceItem } from "../types";

const DB_NAME = "scholar_global_cache";
const DB_VERSION = 2;
const STORE_NAME = "papers";
const REF_LINK_STORE = "refLinks";

/** 링크 관련 필드만 갱신할 때 쓰는 패치 */
export type ReferenceLinkPatch = Partial<
  Pick<
    ReferenceItem,
    "externalLink" | "linkSource" | "linkStatus" | "openAlexId" | "doi"
  >
>;

export interface TrailChunk {
  chunkId: string;
  section: string;
  text: string;
  embedding?: number[];
  paperId: string;
  paperTitle: string;
}

interface ScholarDB extends DBSchema {
  papers: {
    key: string;
    value: CachedPaper;
  };
  /** 제목(정규화) → OpenAlex 링크. 논문 간 공유되므로 같은 참고문헌은 한 번만 조회한다. */
  refLinks: {
    key: string;
    value: RefLinkRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<ScholarDB>> | null = null;

export const getDB = () => {
  if (!dbPromise) {
    dbPromise = openDB<ScholarDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, {
            keyPath: "paperId",
          });
        }

        if (!db.objectStoreNames.contains(REF_LINK_STORE)) {
          db.createObjectStore(REF_LINK_STORE, {
            keyPath: "key",
          });
        }
      },
    });
  }

  return dbPromise;
};

/**
 * 재파싱된 참고문헌으로 덮어쓰되,
 * 이전에 찾아둔 링크(OpenAlex 등)가 사라지지 않도록 보존한다.
 */
function mergeReferences(
  previous: Record<string, ReferenceItem> = {},
  next: Record<string, ReferenceItem> = {}
): Record<string, ReferenceItem> {
  if (Object.keys(next).length === 0) {
    return previous;
  }

  const merged: Record<string, ReferenceItem> = {};

  for (const [key, ref] of Object.entries(next)) {
    const old = previous[key];

    merged[key] =
      !ref.externalLink && old?.externalLink
        ? {
            ...ref,
            externalLink: old.externalLink,
            linkSource: old.linkSource,
            openAlexId: ref.openAlexId ?? old.openAlexId,
            doi: ref.doi ?? old.doi,
          }
        : ref;
  }

  return merged;
}

export const globalPaperCache = {
  async getPaper(paperId: string): Promise<CachedPaper | undefined> {
    const db = await getDB();
    return db.get(STORE_NAME, paperId);
  },

  async setPaper(paper: CachedPaper): Promise<void> {
    const db = await getDB();
    await db.put(STORE_NAME, paper);
  },

  async upsertPaper(paper: CachedPaper): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readwrite");

    const existing = await tx.store.get(paper.paperId);

    await tx.store.put({
      ...existing,
      ...paper,
      identifiers: {
        ...existing?.identifiers,
        ...paper.identifiers,
      },
      references: mergeReferences(existing?.references, paper.references),
      chunks:
        paper.chunks.length > 0
          ? paper.chunks
          : existing?.chunks ?? [],
    });

    await tx.done;
  },

  /**
   * 저장된 논문의 참고문헌에 링크 정보만 덧붙인다.
   * 논문이 아직 저장되지 않았다면 아무것도 하지 않는다. (refLinks 캐시에는 이미 남아 있다.)
   */
  async patchReferences(
    paperId: string,
    patches: Record<string, ReferenceLinkPatch>
  ): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const paper = await tx.store.get(paperId);

    if (paper) {
      for (const [refKey, patch] of Object.entries(patches)) {
        const ref = paper.references[refKey];

        if (ref) {
          paper.references[refKey] = { ...ref, ...patch };
        }
      }

      await tx.store.put(paper);
    }

    await tx.done;
  },

  async getRefLinks(
    keys: string[]
  ): Promise<Map<string, RefLinkRecord>> {
    const db = await getDB();
    const tx = db.transaction(REF_LINK_STORE, "readonly");
    const rows = await Promise.all(keys.map((key) => tx.store.get(key)));

    await tx.done;

    return new Map(
      rows
        .filter((row): row is RefLinkRecord => row !== undefined)
        .map((row) => [row.key, row])
    );
  },

  async putRefLink(record: RefLinkRecord): Promise<void> {
    const db = await getDB();
    await db.put(REF_LINK_STORE, record);
  },

  async getChunksForTrail(
    paperIds: string[]
  ): Promise<TrailChunk[]> {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);

    const papers = await Promise.all(
      paperIds.map((id) => store.get(id))
    );

    await tx.done;

    return papers
      .filter((p): p is CachedPaper => p !== undefined)
      .flatMap((paper) =>
        paper.chunks.map((chunk) => ({
          ...chunk,
          paperId: paper.paperId,
          paperTitle: paper.title,
        }))
      );
  },
};
