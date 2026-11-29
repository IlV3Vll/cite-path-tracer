import type { TrailChunk } from "../store/globalPaperCache";

/**
 * Retriever 공통 타입 (docs/04 §3.4, §4).
 *
 * 설계 원칙
 * - 호출 측(chatStore, UI)은 검색 알고리즘을 모른다. `Retriever`만 안다.
 * - 입력은 호출 측이 범위를 정한 chunk 목록이다. Trail 범위 결정(D-6)은 Retriever의 책임이 아니다.
 * - 결과는 문자열이 아니라 원문 위치(paperId, chunkId)와 연결된 구조다.
 * - 실험 기록을 위해 사용한 전략 이름, 소요 시간, 중간 단계 후보를 함께 반환한다 (docs/02 §2.6).
 */

/** chunkId는 논문 안에서만 유일하므로, 논문 간 유일한 키는 paperId와 함께 만든다. */
export function chunkKey(chunk: { paperId: string; chunkId: string }): string {
  return `${chunk.paperId}#${chunk.chunkId}`;
}

/**
 * topK를 지정하지 않았을 때의 값. 튜닝한 값이 아니다.
 * 실험에서는 항상 topK를 명시해 조건을 통제한다 (docs/03 §4).
 */
export const DEFAULT_TOP_K = 5;

export interface RetrievalQuery {
  /** 사용자 질문 */
  text: string;
  topK?: number;
}

/** 검색된 근거 한 건 (docs/04 §3.4) */
export interface RetrievedContext {
  paperId: string;
  chunkId: string;
  text: string;
  /** chunk가 속한 섹션 제목 */
  sectionHeading?: string;
  /**
   * 이 chunk가 인용한 참고문헌 키.
   * 이 값을 소비하는 쪽은 parserVersion 1(레거시) 레코드에서 []가 "정보 없음"임을 고려해야 한다 (docs/04 §3.6).
   */
  referenceIds: string[];
  /** 전략마다 의미와 범위가 다르다(BM25 점수, 코사인 유사도, RRF 점수, reranker 점수). 전략 간 직접 비교하지 않는다. */
  score: number;
  /** 1부터 시작하는 순위 */
  rank: number;
  /**
   * 검색 점수 없이 규칙으로 붙인 근거의 출처. 지금은 논문 전체를 묻는 질문(scope global)에 붙이는 초록만 있다.
   * 이 경우 score는 의미가 없다(0). UI는 유사도를 표시하지 않는다.
   */
  source?: "abstract";
}

export interface RetrievalResult {
  /** 사용한 전략 이름. 파라미터를 포함한다 (예: `bm25(k1=1.5,b=0.75)`) */
  strategy: string;
  contexts: RetrievedContext[];
  /** retrieve 호출 전체 소요 시간(ms). 임베딩 생성 시간을 포함한다 */
  elapsedMs: number;
  /** 검색 대상으로 받은 chunk 수 (빈 텍스트 포함) */
  candidateCount: number;
  /**
   * 조합형 전략(hybrid, reranking)의 중간 단계 후보. 키는 단계 이름.
   * 예: 재정렬 전 후보 풀의 Recall을 측정해 "reranker는 놓친 근거를 복구하지 못한다"(docs/02 §2.6)를 확인하는 데 쓴다.
   */
  stages?: Record<string, RetrievedContext[]>;
}

export interface Retriever {
  readonly name: string;
  retrieve(query: RetrievalQuery, chunks: TrailChunk[]): Promise<RetrievalResult>;
}

export function toContext(
  chunk: TrailChunk,
  score: number,
  rank: number
): RetrievedContext {
  return {
    paperId: chunk.paperId,
    chunkId: chunk.chunkId,
    text: chunk.text,
    sectionHeading: chunk.section,
    referenceIds: chunk.referenceIds,
    score,
    rank,
  };
}

/** 점수 내림차순, 같으면 입력 순서 오름차순으로 정렬해 결과를 결정적으로 만든다. */
export function rankByScore<T>(
  items: Array<{ item: T; score: number; order: number }>
): Array<{ item: T; score: number; order: number }> {
  return [...items].sort((a, b) => b.score - a.score || a.order - b.order);
}

export function resolveTopK(query: RetrievalQuery): number {
  const k = query.topK ?? DEFAULT_TOP_K;
  if (!Number.isInteger(k) || k < 1) {
    throw new RangeError(`topK는 1 이상의 정수여야 한다: ${k}`);
  }
  return k;
}

/** 경과 시간을 재는 작은 헬퍼. 브라우저와 Node 모두에 performance가 있다. */
export async function timed<T>(
  fn: () => Promise<T>
): Promise<{ value: T; elapsedMs: number }> {
  const start = performance.now();
  const value = await fn();
  return { value, elapsedMs: performance.now() - start };
}
