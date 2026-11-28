import type { EmbeddingStore } from "./dense.ts";

/**
 * 영속화된 chunk 임베딩 한 건. IndexedDB `embeddings` 스토어의 레코드 모양이다.
 * `id`는 `namespace + 구분자 + chunk 키(본문 지문 포함)`라서 모델·접두어·설정·본문이 하나라도 다르면 다른 레코드가 된다.
 */
export interface EmbeddingRecord {
  id: string;
  namespace: string;
  /** 논문별 정리·진단용. chunk 키(`paperId#chunkId@지문`)에서 뽑는다. */
  paperId: string;
  dim: number;
  /** float32로 저장한다. 임베더 출력이 float32라 값이 달라지지 않는다. */
  vector: Float32Array;
  savedAt: number;
}

/** 저장소 접근 계층. IndexedDB 구현(`idbEmbeddingBackend.ts`)과 테스트용 메모리 구현이 있다. */
export interface EmbeddingBackend {
  get(ids: string[]): Promise<Array<EmbeddingRecord | undefined>>;
  put(records: EmbeddingRecord[]): Promise<void>;
  /** namespace가 `keep`과 다른 레코드를 지우고 지운 수를 반환한다(모델·설정이 바뀐 뒤 쓸 수 없게 된 파생 데이터). */
  deleteOtherNamespaces(keep: string): Promise<number>;
}

const SEP = "\u0000";

/**
 * 임베딩 캐시의 형식 버전. 벡터 계산 방식(접두어 처리, 정규화, batch 구성 등)이 바뀌면 올린다.
 * 모델 가중치 파일이 바뀌면 `LOCAL_EMBEDDING_REVISION`(localSearch.ts)도 함께 올린다.
 */
export const EMBEDDING_CACHE_VERSION = 1;

function paperIdOf(chunkKeyWithFingerprint: string): string {
  const at = chunkKeyWithFingerprint.indexOf("#");
  return at > 0 ? chunkKeyWithFingerprint.slice(0, at) : "";
}

function isUsable(record: EmbeddingRecord | undefined, id: string): record is EmbeddingRecord {
  if (!record || record.id !== id) return false;
  const v = record.vector;
  if (!(v instanceof Float32Array) || v.length === 0 || v.length !== record.dim) return false;
  for (let i = 0; i < v.length; i++) if (!Number.isFinite(v[i])) return false;
  return true;
}

export interface PersistentEmbeddingStoreOptions {
  backend: EmbeddingBackend;
  /**
   * 벡터를 서로 바꿔 쓸 수 없게 만드는 모든 조건. namespace에 덧붙는다.
   * 예: 모델 가중치 리비전, 캐시 형식 버전, batch 크기(batch 구성에 따라 벡터가 달라진다, KI-27).
   */
  salt: string;
  now?: () => number;
  /** 저장소 오류를 알리는 곳. 기본은 console.warn. 오류가 나도 검색은 계속된다(다시 계산). */
  onError?: (where: string, err: unknown) => void;
}

/**
 * 메모리 위에 영속 계층을 얹은 임베딩 저장소.
 * - 읽기: 메모리 → 영속 계층 순서. 영속 계층에서 읽은 것은 메모리에 올린다.
 * - 쓰기: 메모리와 영속 계층 모두. 영속 계층 쓰기가 실패해도 메모리에는 남는다.
 * - 영속 레코드가 손상됐거나(차원 불일치, 유한하지 않은 값, id 불일치) 읽기 오류가 나면 없는 것으로 보고 다시 계산하게 한다.
 */
export class PersistentEmbeddingStore implements EmbeddingStore {
  private readonly backend: EmbeddingBackend;
  private readonly salt: string;
  private readonly now: () => number;
  private readonly onError: (where: string, err: unknown) => void;
  private readonly memory = new Map<string, number[]>();

  constructor(options: PersistentEmbeddingStoreOptions) {
    this.backend = options.backend;
    this.salt = options.salt;
    this.now = options.now ?? Date.now;
    this.onError =
      options.onError ?? ((where, err) => console.warn(`[embeddingStore] ${where} 실패(다시 계산한다):`, err));
  }

  /** 이 저장소가 쓰는 실제 namespace. `deleteOtherNamespaces`에 넘긴다. */
  fullNamespace(namespace: string): string {
    return `${namespace}|${this.salt}`;
  }

  private id(namespace: string, key: string): string {
    return `${this.fullNamespace(namespace)}${SEP}${key}`;
  }

  async getMany(namespace: string, keys: string[]): Promise<Map<string, number[]>> {
    const found = new Map<string, number[]>();
    const missing: string[] = [];
    for (const key of keys) {
      const hit = this.memory.get(this.id(namespace, key));
      if (hit) found.set(key, hit);
      else missing.push(key);
    }
    if (missing.length === 0) return found;

    try {
      const ids = missing.map((key) => this.id(namespace, key));
      const records = await this.backend.get(ids);
      missing.forEach((key, i) => {
        const record = records[i];
        if (!isUsable(record, ids[i])) return;
        const vector = Array.from(record.vector);
        this.memory.set(ids[i], vector);
        found.set(key, vector);
      });
    } catch (err) {
      this.onError("읽기", err);
    }
    return found;
  }

  async putMany(namespace: string, entries: Array<[string, number[]]>): Promise<void> {
    const at = this.now();
    const records: EmbeddingRecord[] = [];
    for (const [key, vector] of entries) {
      const id = this.id(namespace, key);
      this.memory.set(id, vector);
      records.push({
        id,
        namespace: this.fullNamespace(namespace),
        paperId: paperIdOf(key),
        dim: vector.length,
        vector: Float32Array.from(vector),
        savedAt: at,
      });
    }
    try {
      await this.backend.put(records);
    } catch (err) {
      this.onError("쓰기", err);
    }
  }

  /**
   * 현재 namespace가 아닌 레코드를 정리한다(모델·설정이 바뀐 뒤 남은 파생 데이터).
   * 논문 본문 등 사용자 데이터는 건드리지 않고, 논문을 다시 열면 현재 설정으로 다시 계산된다. 지운 수를 반환한다.
   */
  async pruneStale(namespace: string): Promise<number> {
    try {
      return await this.backend.deleteOtherNamespaces(this.fullNamespace(namespace));
    } catch (err) {
      this.onError("오래된 레코드 정리", err);
      return 0;
    }
  }
}

/** 테스트·확장 밖 환경용 메모리 백엔드. */
export class MemoryEmbeddingBackend implements EmbeddingBackend {
  readonly records = new Map<string, EmbeddingRecord>();

  async get(ids: string[]): Promise<Array<EmbeddingRecord | undefined>> {
    return ids.map((id) => this.records.get(id));
  }

  async put(records: EmbeddingRecord[]): Promise<void> {
    for (const r of records) this.records.set(r.id, r);
  }

  async deleteOtherNamespaces(keep: string): Promise<number> {
    let n = 0;
    for (const [id, r] of this.records) {
      if (r.namespace !== keep) {
        this.records.delete(id);
        n++;
      }
    }
    return n;
  }
}
