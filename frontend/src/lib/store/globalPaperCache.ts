
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CachedPaper,
  PaperChunk,
  RefLinkRecord,
  ReferenceItem,
} from "../types";
import { canonicalArxivId } from "../ids/arxivId";
import { normalizeCachedPaper, type StoredPaper } from "./paperModel";
import type { EmbeddingRecord } from "../retrieval/persistentEmbeddingStore";
import type { TrailRecord } from "../chat/trailStore";
import { isExpiredPaper } from "./paperExpiry";

const DB_NAME = "scholar_global_cache";
/**
 * v3: papers 스토어에 식별자 인덱스(byArxivId / byDoi / byOpenAlexId) 추가. 기존 레코드는 수정하지 않는다.
 * v4: chunk 임베딩 캐시 스토어(embeddings) 추가. 기존 스토어와 레코드는 수정하지 않는다.
 * v5: Trail 저장소(trails) 추가(D-6). 기존 스토어와 레코드는 수정하지 않는다.
 */
const DB_VERSION = 5;
const STORE_NAME = "papers";
const REF_LINK_STORE = "refLinks";
export const EMBEDDING_STORE = "embeddings";
export const TRAIL_STORE = "trails";

/** 논문 외부 식별자 종류 → papers 스토어 인덱스 이름 */
const IDENTIFIER_INDEX = {
  arxivId: "byArxivId",
  doi: "byDoi",
  openAlexId: "byOpenAlexId",
} as const;

export type PaperIdentifierKind = keyof typeof IDENTIFIER_INDEX;

/** 링크 관련 필드만 갱신할 때 쓰는 패치 */
export type ReferenceLinkPatch = Partial<
  Pick<
    ReferenceItem,
    "externalLink" | "linkSource" | "linkStatus" | "openAlexId" | "doi"
  >
>;

export interface TrailChunk extends PaperChunk {
  paperId: string;
  paperTitle: string;
}

interface ScholarDB extends DBSchema {
  papers: {
    key: string;
    /** 레거시(parserVersion 1) 레코드가 섞여 있을 수 있으므로 읽을 때 normalizeCachedPaper를 거친다 */
    value: StoredPaper;
    indexes: {
      byArxivId: string;
      byDoi: string;
      byOpenAlexId: string;
    };
  };
  /** 제목(정규화) → OpenAlex 링크. 논문 간 공유되므로 같은 참고문헌은 한 번만 조회한다. */
  refLinks: {
    key: string;
    value: RefLinkRecord;
  };
  /** chunk 임베딩 캐시(파생 데이터). 논문 본문에서 다시 계산할 수 있다. */
  embeddings: {
    key: string;
    value: EmbeddingRecord;
    indexes: {
      byNamespace: string;
      byPaper: string;
    };
  };
  /** Trail(대화 + 확정 노드) 이력. 다시 만들 수 없는 사용자 데이터다(chat/trailStore.ts). */
  trails: {
    key: string;
    value: TrailRecord;
    indexes: {
      byUpdatedAt: number;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<ScholarDB>> | null = null;

export const getDB = () => {
  if (!dbPromise) {
    dbPromise = openDB<ScholarDB>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        const papers = db.objectStoreNames.contains(STORE_NAME)
          ? tx.objectStore(STORE_NAME)
          : db.createObjectStore(STORE_NAME, {
              keyPath: "paperId",
            });

        // 기존 레코드는 createIndex 시점에 자동으로 색인된다. 식별자가 없는 레코드는 색인에서 빠진다.
        for (const [kind, indexName] of Object.entries(IDENTIFIER_INDEX)) {
          if (!papers.indexNames.contains(indexName)) {
            papers.createIndex(indexName, `identifiers.${kind}`);
          }
        }

        if (!db.objectStoreNames.contains(REF_LINK_STORE)) {
          db.createObjectStore(REF_LINK_STORE, {
            keyPath: "key",
          });
        }

        if (!db.objectStoreNames.contains(EMBEDDING_STORE)) {
          const embeddings = db.createObjectStore(EMBEDDING_STORE, { keyPath: "id" });
          embeddings.createIndex("byNamespace", "namespace");
          embeddings.createIndex("byPaper", "paperId");
        }

        if (!db.objectStoreNames.contains(TRAIL_STORE)) {
          const trails = db.createObjectStore(TRAIL_STORE, { keyPath: "id" });
          trails.createIndex("byUpdatedAt", "updatedAt");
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
    const stored = await db.get(STORE_NAME, paperId);
    return stored ? normalizeCachedPaper(stored) : undefined;
  },

  /**
   * 외부 식별자로 캐시된 논문의 paperId를 찾는다. 없으면 undefined.
   * 참고문헌(ReferenceItem.arxivId / doi / openAlexId)이 이미 읽은 논문인지 확인하는 용도다.
   */
  async findPaperIdByIdentifier(
    kind: PaperIdentifierKind,
    value: string
  ): Promise<string | undefined> {
    const normalized =
      kind === "arxivId"
        ? canonicalArxivId(value)
        : kind === "doi"
          ? value.trim().toLowerCase()
          : value.trim();

    if (!normalized) {
      return undefined;
    }

    const db = await getDB();
    return db.getKeyFromIndex(STORE_NAME, IDENTIFIER_INDEX[kind], normalized);
  },

  /**
   * 주어진 paperId 중 캐시에 없는 것(TTL로 지워졌거나 아직 열지 않은 논문)을 돌려준다.
   * 이전 Trail로 합칠 때 검색되지 않는 논문을 알리는 용도다. 본문은 읽지 않고 키만 확인한다.
   */
  async findMissingPaperIds(paperIds: readonly string[]): Promise<string[]> {
    if (paperIds.length === 0) return [];
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const keys = await Promise.all(paperIds.map((id) => tx.store.getKey(id)));
    await tx.done;
    return paperIds.filter((_, i) => keys[i] === undefined);
  },

  async setPaper(paper: CachedPaper): Promise<void> {
    const db = await getDB();
    await db.put(STORE_NAME, paper);
  },

  async upsertPaper(paper: CachedPaper): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readwrite");

    const stored = await tx.store.get(paper.paperId);
    const existing = stored ? normalizeCachedPaper(stored) : undefined;

    // 이번 파싱에서 본문을 얻지 못했다면, 기존 본문과 그에 딸린 citations / parserVersion을 함께 보존한다.
    // (chunks만 남기면 citations가 chunkId를 잃은 채 새 파서 버전으로 표시된다)
    const keepBody = paper.chunks.length === 0 && existing !== undefined;

    await tx.store.put({
      ...existing,
      ...paper,
      identifiers: {
        ...existing?.identifiers,
        ...paper.identifiers,
      },
      references: mergeReferences(existing?.references, paper.references),
      ...(keepBody
        ? {
            chunks: existing.chunks,
            citations: existing.citations,
            parserVersion: existing.parserVersion,
          }
        : {}),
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

  /**
   * 마지막 방문 뒤 `ttlMs`가 지난 논문과 그 논문의 임베딩을 지운다(TTL). `protectedIds`는 지우지 않는다.
   * 논문 하나의 삭제는 한 트랜잭션에서 읽은 최신 레코드로 다시 판단하므로, 그 사이에 열린(갱신된) 논문은 지워지지 않는다.
   * refLinks(제목 → OpenAlex 링크)는 논문 간에 공유되는 작은 데이터라 지우지 않는다.
   */
  async removeExpiredPapers(options: {
    now: number;
    ttlMs: number;
    protectedIds?: ReadonlySet<string>;
  }): Promise<{ papers: number; embeddings: number }> {
    const { now, ttlMs, protectedIds } = options;
    const db = await getDB();
    const tx = db.transaction([STORE_NAME, EMBEDDING_STORE], "readwrite");
    const papers = tx.objectStore(STORE_NAME);
    const embeddings = tx.objectStore(EMBEDDING_STORE);
    const byPaper = embeddings.index("byPaper");

    let paperCount = 0;
    let embeddingCount = 0;
    let cursor = await papers.openCursor();
    while (cursor) {
      const { paperId, lastVisitedAt, parsedAt } = cursor.value;
      if (isExpiredPaper({ paperId, lastVisitedAt, parsedAt }, now, ttlMs, protectedIds)) {
        const keys = await byPaper.getAllKeys(paperId);
        await Promise.all(keys.map((key) => embeddings.delete(key)));
        await cursor.delete();
        paperCount++;
        embeddingCount += keys.length;
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    return { papers: paperCount, embeddings: embeddingCount };
  },

  async getChunksForTrail(
    paperIds: string[]
  ): Promise<TrailChunk[]> {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);

    const stored = await Promise.all(
      paperIds.map((id) => store.get(id))
    );

    await tx.done;

    return stored
      .filter((p): p is StoredPaper => p !== undefined)
      .map(normalizeCachedPaper)
      .flatMap((paper) =>
        paper.chunks.map((chunk) => ({
          ...chunk,
          paperId: paper.paperId,
          paperTitle: paper.title,
        }))
      );
  },
};
