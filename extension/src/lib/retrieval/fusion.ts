import type { TrailChunk } from "../store/globalPaperCache";
import {
  chunkKey,
  rankByScore,
  resolveTopK,
  timed,
  type RetrievalQuery,
  type RetrievalResult,
  type RetrievedContext,
  type Retriever,
} from "./types.ts";

/**
 * Reciprocal Rank Fusion. 각 순위 목록에서 항목의 점수는 1 / (k + rank)이고, 목록들의 점수를 합산한다.
 * 한 목록에 같은 키가 여러 번 있으면 첫 등장만 센다. k=60은 원 논문이 제시한 값이며 이 데이터에 맞춰 튜닝한 값이 아니다.
 */
export function reciprocalRankFusion(
  rankings: string[][],
  k = 60
): Map<string, number> {
  if (!(k >= 0)) throw new RangeError(`k는 0 이상이어야 한다: ${k}`);
  const scores = new Map<string, number>();
  for (const ranking of rankings) {
    const seen = new Set<string>();
    ranking.forEach((key, index) => {
      if (seen.has(key)) return;
      seen.add(key);
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1));
    });
  }
  return scores;
}

export interface HybridOptions {
  rrfK?: number;
  /** 각 하위 Retriever에서 가져올 후보 수. 튜닝한 값이 아니며, 결합 효과를 보려면 topK보다 충분히 커야 한다. */
  candidatesPerRetriever?: number;
}

/**
 * 여러 Retriever의 순위를 RRF로 결합한다 (docs/03 §6 조건 4의 후보 결합 단계).
 * 하위 Retriever는 병렬로 실행하므로 elapsedMs는 합이 아니라 전체 경과 시간이다.
 * 각 하위 Retriever의 후보는 `stages`에 이름으로 남는다.
 */
export class HybridRetriever implements Retriever {
  readonly name: string;
  private readonly retrievers: Retriever[];
  private readonly rrfK: number;
  private readonly candidatesPerRetriever: number;

  constructor(retrievers: Retriever[], options: HybridOptions = {}) {
    this.retrievers = retrievers;
    if (retrievers.length < 2) {
      throw new RangeError("HybridRetriever에는 Retriever가 2개 이상 필요하다");
    }
    const names = retrievers.map((r) => r.name);
    if (new Set(names).size !== names.length) {
      throw new Error(`하위 Retriever 이름이 중복된다: ${names.join(", ")}`);
    }
    this.rrfK = options.rrfK ?? 60;
    this.candidatesPerRetriever = options.candidatesPerRetriever ?? 50;
    if (!Number.isInteger(this.candidatesPerRetriever) || this.candidatesPerRetriever < 1) {
      throw new RangeError(
        `candidatesPerRetriever는 1 이상의 정수여야 한다: ${this.candidatesPerRetriever}`
      );
    }
    this.name = `rrf(k=${this.rrfK},pool=${this.candidatesPerRetriever};${names.join("+")})`;
  }

  async retrieve(
    query: RetrievalQuery,
    chunks: TrailChunk[]
  ): Promise<RetrievalResult> {
    const topK = resolveTopK(query);

    const { value, elapsedMs } = await timed(async () => {
      const results = await Promise.all(
        this.retrievers.map((r) =>
          r.retrieve({ text: query.text, topK: this.candidatesPerRetriever }, chunks)
        )
      );

      const stages: Record<string, RetrievedContext[]> = {};
      const byKey = new Map<string, RetrievedContext>();
      const firstSeen = new Map<string, number>();
      results.forEach((result, i) => {
        stages[this.retrievers[i].name] = result.contexts;
        for (const ctx of result.contexts) {
          const key = chunkKey(ctx);
          if (!byKey.has(key)) {
            byKey.set(key, ctx);
            firstSeen.set(key, firstSeen.size);
          }
        }
      });

      const fused = reciprocalRankFusion(
        results.map((r) => r.contexts.map(chunkKey)),
        this.rrfK
      );

      const ranked = rankByScore(
        [...fused.entries()].map(([key, score]) => ({
          item: byKey.get(key) as RetrievedContext,
          score,
          order: firstSeen.get(key) as number,
        }))
      );

      const contexts = ranked
        .slice(0, topK)
        .map((r, i) => ({ ...r.item, score: r.score, rank: i + 1 }));
      return { contexts, stages };
    });

    return {
      strategy: this.name,
      contexts: value.contexts,
      elapsedMs,
      candidateCount: chunks.length,
      stages: value.stages,
    };
  }
}
