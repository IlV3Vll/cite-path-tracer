import type { TrailChunk } from "../store/globalPaperCache";
import {
  chunkKey,
  rankByScore,
  resolveTopK,
  timed,
  toContext,
  type RetrievalQuery,
  type RetrievalResult,
  type Retriever,
} from "./types.ts";

/**
 * 임베딩 모델 어댑터.
 *
 * 모델 선택, 실행 위치(브라우저/서버), 차원은 아직 확정되지 않았다 (docs/04 §2 Dense Embedding: OPEN).
 * 이 인터페이스만 정의하고 구체 모델은 실험하는 쪽에서 주입한다.
 * 서버에서 임베딩을 계산하는 경우 chunk 본문이 서버로 전송되므로 D-3의 전송 경계 결정이 먼저 필요하다.
 */
export interface Embedder {
  /** 모델 식별자. 임베딩 캐시의 네임스페이스에 쓰이므로 모델·버전이 바뀌면 값도 달라져야 한다. */
  readonly modelId: string;
  /** 입력과 같은 길이·순서의 벡터를 반환한다. */
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * 임베딩 저장소. 영속화 지점이다.
 * 기본 구현은 메모리뿐이다. IndexedDB 구현은 저장 정책(용량, 만료, 삭제)이 정해진 뒤에 만든다.
 */
export interface EmbeddingStore {
  getMany(namespace: string, keys: string[]): Promise<Map<string, number[]>>;
  putMany(namespace: string, entries: Array<[string, number[]]>): Promise<void>;
}

export class InMemoryEmbeddingStore implements EmbeddingStore {
  private readonly data = new Map<string, Map<string, number[]>>();

  async getMany(namespace: string, keys: string[]): Promise<Map<string, number[]>> {
    const ns = this.data.get(namespace);
    const found = new Map<string, number[]>();
    if (!ns) return found;
    for (const key of keys) {
      const vector = ns.get(key);
      if (vector) found.set(key, vector);
    }
    return found;
  }

  async putMany(namespace: string, entries: Array<[string, number[]]>): Promise<void> {
    let ns = this.data.get(namespace);
    if (!ns) {
      ns = new Map();
      this.data.set(namespace, ns);
    }
    for (const [key, vector] of entries) ns.set(key, vector);
  }

  /** 테스트·진단용 */
  size(namespace: string): number {
    return this.data.get(namespace)?.size ?? 0;
  }
}

export interface DenseOptions {
  embedder: Embedder;
  store?: EmbeddingStore;
  /** 질의 앞에 붙일 접두어. 접두어를 요구하는 모델(예: e5 계열)용이며, 모델 문서를 확인해 지정한다. */
  queryPrefix?: string;
  /** 문서 앞에 붙일 접두어. 위와 같다. 캐시 네임스페이스에 포함된다. */
  documentPrefix?: string;
  /** 한 번에 embed에 넘길 텍스트 수 */
  batchSize?: number;
}

/** FNV-1a 32비트. 암호학적 용도가 아니라 본문이 바뀐 chunk의 캐시를 무효화하기 위한 지문이다. */
export function textFingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function assertVector(vector: unknown, where: string): asserts vector is number[] {
  if (
    !Array.isArray(vector) ||
    vector.length === 0 ||
    !vector.every((x) => typeof x === "number" && Number.isFinite(x))
  ) {
    throw new Error(`${where}: 임베딩은 유한한 숫자의 비어 있지 않은 배열이어야 한다`);
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Dense 검색 (docs/03 §6 조건 3). 질의와 chunk의 코사인 유사도로 순위를 매긴다.
 *
 * - chunk 임베딩은 (모델, 접두어, chunk 키, 본문 지문)별로 store에 캐시한다. 질의 임베딩은 캐시하지 않는다.
 * - 빈 텍스트 chunk는 제외한다.
 * - 임계값 없이 유사도 상위 topK를 모두 반환한다.
 */
export class DenseRetriever implements Retriever {
  readonly name: string;
  private readonly embedder: Embedder;
  private readonly store: EmbeddingStore;
  private readonly queryPrefix: string;
  private readonly documentPrefix: string;
  private readonly batchSize: number;

  constructor(options: DenseOptions) {
    this.embedder = options.embedder;
    this.store = options.store ?? new InMemoryEmbeddingStore();
    this.queryPrefix = options.queryPrefix ?? "";
    this.documentPrefix = options.documentPrefix ?? "";
    this.batchSize = options.batchSize ?? 32;
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1) {
      throw new RangeError(`batchSize는 1 이상의 정수여야 한다: ${this.batchSize}`);
    }
    this.name = `dense(${this.embedder.modelId})`;
  }

  private get namespace(): string {
    return `${this.embedder.modelId}|doc:${this.documentPrefix}`;
  }

  async retrieve(
    query: RetrievalQuery,
    chunks: TrailChunk[]
  ): Promise<RetrievalResult> {
    const topK = resolveTopK(query);

    const { value: contexts, elapsedMs } = await timed(async () => {
      const docs = chunks
        .map((chunk, order) => ({
          chunk,
          order,
          key: `${chunkKey(chunk)}@${textFingerprint(chunk.text)}`,
        }))
        .filter((d) => d.chunk.text.trim().length > 0);
      if (docs.length === 0) return [];

      const uniqueKeys = [...new Set(docs.map((d) => d.key))];
      const cached = await this.store.getMany(this.namespace, uniqueKeys);

      const queued = new Set<string>();
      const missing = docs.filter((d) => {
        if (cached.has(d.key) || queued.has(d.key)) return false;
        queued.add(d.key);
        return true;
      });
      const fresh: Array<[string, number[]]> = [];
      for (let i = 0; i < missing.length; i += this.batchSize) {
        const batch = missing.slice(i, i + this.batchSize);
        const vectors = await this.embedder.embed(
          batch.map((d) => this.documentPrefix + d.chunk.text)
        );
        if (vectors.length !== batch.length) {
          throw new Error(
            `embed가 ${batch.length}개 입력에 ${vectors.length}개 벡터를 반환했다`
          );
        }
        vectors.forEach((vector, j) => {
          assertVector(vector, `chunk ${batch[j].key}`);
          fresh.push([batch[j].key, vector]);
          cached.set(batch[j].key, vector);
        });
      }
      if (fresh.length > 0) await this.store.putMany(this.namespace, fresh);

      const [queryVector] = await this.embedder.embed([this.queryPrefix + query.text]);
      assertVector(queryVector, "질의");

      const scored = docs.map((d) => {
        const vector = cached.get(d.key) as number[];
        if (vector.length !== queryVector.length) {
          throw new Error(
            `임베딩 차원이 다르다(질의 ${queryVector.length}, chunk ${vector.length}). ` +
              `같은 modelId로 다른 모델을 썼다면 캐시를 비워야 한다`
          );
        }
        return { item: d.chunk, score: cosine(queryVector, vector), order: d.order };
      });

      return rankByScore(scored)
        .slice(0, topK)
        .map((r, i) => toContext(r.item, r.score, i + 1));
    });

    return {
      strategy: this.name,
      contexts,
      elapsedMs,
      candidateCount: chunks.length,
    };
  }
}
