import type { TrailChunk } from "../store/globalPaperCache";
import {
  resolveTopK,
  timed,
  toContext,
  type RetrievalQuery,
  type RetrievalResult,
  type Retriever,
} from "./types.ts";

/**
 * 질문을 보지 않고 입력 순서대로 앞의 topK개 chunk를 반환하는 하한 기준선 (docs/02 §2.6의 passthrough).
 * 다른 전략이 "아무 검색도 하지 않는 것"보다 나은지 확인하는 용도이며 제품 후보가 아니다.
 */
export class PassthroughRetriever implements Retriever {
  readonly name = "passthrough";

  async retrieve(
    query: RetrievalQuery,
    chunks: TrailChunk[]
  ): Promise<RetrievalResult> {
    const topK = resolveTopK(query);
    const { value: contexts, elapsedMs } = await timed(async () =>
      chunks
        .filter((c) => c.text.trim().length > 0)
        .slice(0, topK)
        .map((c, i) => toContext(c, 0, i + 1))
    );
    return {
      strategy: this.name,
      contexts,
      elapsedMs,
      candidateCount: chunks.length,
    };
  }
}
