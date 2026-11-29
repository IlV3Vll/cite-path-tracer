import type { TrailChunk } from "../store/globalPaperCache";
import { defaultTokenizer, type Tokenizer } from "./tokenizer.ts";
import {
  rankByScore,
  resolveTopK,
  timed,
  toContext,
  type RetrievalQuery,
  type RetrievalResult,
  type Retriever,
} from "./types.ts";

export interface Bm25Options {
  /** 용어 빈도 포화 정도. 널리 쓰이는 기본값이며 이 데이터에 맞춰 튜닝한 값이 아니다. */
  k1?: number;
  /** 문서 길이 정규화 강도 (0~1). 위와 같다. */
  b?: number;
  tokenizer?: Tokenizer;
}

/**
 * BM25 기준선 (docs/04 §5, docs/03 §6 조건 1).
 *
 * - 호출마다 전달받은 chunk 전체로 통계(df, 평균 길이)를 다시 계산한다.
 *   Trail 한 개의 chunk 수(수백~수천)에서는 비용이 작아 색인을 저장하지 않는다.
 *   규모가 커져 병목이 되면 그때 색인 영속화를 검토한다.
 * - IDF는 음수가 되지 않는 Lucene 형식 ln(1 + (N - n + 0.5) / (n + 0.5))를 쓴다.
 * - 질의 용어 중복은 한 번으로 센다.
 * - 점수가 0인 chunk(질의 용어가 하나도 없음)는 결과에서 제외한다. 따라서 결과가 topK보다 적을 수 있다.
 */
export class Bm25Retriever implements Retriever {
  readonly name: string;
  private readonly k1: number;
  private readonly b: number;
  private readonly tokenizer: Tokenizer;

  constructor(options: Bm25Options = {}) {
    this.k1 = options.k1 ?? 1.5;
    this.b = options.b ?? 0.75;
    this.tokenizer = options.tokenizer ?? defaultTokenizer;
    if (!(this.k1 >= 0)) throw new RangeError(`k1은 0 이상이어야 한다: ${this.k1}`);
    if (!(this.b >= 0 && this.b <= 1)) {
      throw new RangeError(`b는 0~1 사이여야 한다: ${this.b}`);
    }
    this.name = `bm25(k1=${this.k1},b=${this.b})`;
  }

  async retrieve(
    query: RetrievalQuery,
    chunks: TrailChunk[]
  ): Promise<RetrievalResult> {
    const topK = resolveTopK(query);

    const { value: contexts, elapsedMs } = await timed(async () => {
      const queryTerms = [...new Set(this.tokenizer(query.text))];
      if (queryTerms.length === 0 || chunks.length === 0) return [];

      const docs = chunks.map((chunk) => {
        const tf = new Map<string, number>();
        let length = 0;
        for (const token of this.tokenizer(chunk.text)) {
          tf.set(token, (tf.get(token) ?? 0) + 1);
          length += 1;
        }
        return { tf, length };
      });

      const n = docs.length;
      const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / n;
      if (avgLength === 0) return [];

      const idf = new Map<string, number>();
      for (const term of queryTerms) {
        let df = 0;
        for (const d of docs) if (d.tf.has(term)) df += 1;
        idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
      }

      const scored: Array<{ item: TrailChunk; score: number; order: number }> = [];
      docs.forEach((doc, order) => {
        let score = 0;
        for (const term of queryTerms) {
          const tf = doc.tf.get(term);
          if (!tf) continue;
          const norm = 1 - this.b + (this.b * doc.length) / avgLength;
          score += (idf.get(term) as number) * ((tf * (this.k1 + 1)) / (tf + this.k1 * norm));
        }
        if (score > 0) scored.push({ item: chunks[order], score, order });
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
