import type { TrailChunk } from "../store/globalPaperCache";
import {
  rankByScore,
  resolveTopK,
  timed,
  type RetrievalQuery,
  type RetrievalResult,
  type RetrievedContext,
  type Retriever,
} from "./types.ts";

/**
 * 재정렬 모델 어댑터.
 *
 * docs/03·04의 "Decision Model 또는 다른 Reranker"에 해당한다. 어떤 모델을 쓸지는 확정되지 않았고
 * (공식 문서, 라이선스, 크기, 실행 비용, 배포 가능성 확인 필요: docs/04 §5), Microsoft Decision-1과
 * vLLM Semantic Router의 Decision 3.0/d3는 별개 대상으로 취급한다. 이 파일은 모델 구현을 포함하지 않고
 * 인터페이스와 결합 방식만 제공한다. 점수 함수는 실험하는 쪽에서 주입한다.
 */
export interface Reranker {
  readonly name: string;
  /** candidates와 같은 길이·순서의 점수를 반환한다. 높을수록 관련이 크다. */
  score(query: string, candidates: RetrievedContext[]): Promise<number[]>;
}

export interface RerankingOptions {
  /** 1차 검색에서 가져와 재정렬할 후보 수. topK보다 작게 지정해도 topK로 올려 쓴다. 튜닝한 값이 아니다. */
  candidatePool?: number;
}

/**
 * 1차 Retriever의 후보를 Reranker로 재정렬한다 (docs/03 §6 조건 2, 4의 마지막 단계).
 * 후보 풀에 없는 근거는 복구할 수 없다. 재정렬 전 후보는 `stages`에 남아 이를 측정할 수 있다.
 */
export class RerankingRetriever implements Retriever {
  readonly name: string;
  private readonly base: Retriever;
  private readonly reranker: Reranker;
  private readonly candidatePool: number;

  constructor(base: Retriever, reranker: Reranker, options: RerankingOptions = {}) {
    this.base = base;
    this.reranker = reranker;
    this.candidatePool = options.candidatePool ?? 30;
    if (!Number.isInteger(this.candidatePool) || this.candidatePool < 1) {
      throw new RangeError(`candidatePool은 1 이상의 정수여야 한다: ${this.candidatePool}`);
    }
    this.name = `${base.name}+${reranker.name}(pool=${this.candidatePool})`;
  }

  async retrieve(
    query: RetrievalQuery,
    chunks: TrailChunk[]
  ): Promise<RetrievalResult> {
    const topK = resolveTopK(query);

    const { value, elapsedMs } = await timed(async () => {
      const first = await this.base.retrieve(
        { text: query.text, topK: Math.max(this.candidatePool, topK) },
        chunks
      );
      const candidates = first.contexts;
      if (candidates.length === 0) return { contexts: [], first };

      const scores = await this.reranker.score(query.text, candidates);
      if (
        !Array.isArray(scores) ||
        scores.length !== candidates.length ||
        !scores.every((s) => typeof s === "number" && Number.isFinite(s))
      ) {
        throw new Error(
          `reranker(${this.reranker.name})는 후보 ${candidates.length}개에 대해 유한한 점수 ${candidates.length}개를 반환해야 한다`
        );
      }

      const ranked = rankByScore(
        candidates.map((item, order) => ({ item, score: scores[order], order }))
      );
      const contexts = ranked
        .slice(0, topK)
        .map((r, i) => ({ ...r.item, score: r.score, rank: i + 1 }));
      return { contexts, first };
    });

    return {
      strategy: this.name,
      contexts: value.contexts,
      elapsedMs,
      candidateCount: chunks.length,
      stages: {
        ...(value.first.stages ?? {}),
        [this.base.name]: value.first.contexts,
      },
    };
  }
}
