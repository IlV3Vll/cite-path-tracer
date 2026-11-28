import type { TrailChunk } from "../store/globalPaperCache";
import { chunkKey, type Retriever } from "./types.ts";

/**
 * 검색 평가 (docs/03 §5.1: Recall@K, Precision@K, MRR, NDCG@K, 그리고 §6의 지연시간 기록).
 *
 * 이 모듈은 지표 계산과 실행 루프만 제공한다. 질문과 Gold Evidence 데이터셋은 아직 없으며(docs/03 §4),
 * 라벨링 기준과 규모는 연구 설계 사항이다. 지표 구현이 맞는지는 손으로 계산한 값으로 테스트했지만,
 * 데이터셋이 없으므로 어떤 전략이 낫다는 결과는 아직 없다.
 */

/** 관련도 등급. 키는 chunkKey(paperId#chunkId), 값은 0보다 큰 등급. 이진 라벨이면 1을 쓴다. */
export type Relevance = Record<string, number>;

function relevantCount(relevant: Relevance): number {
  return Object.values(relevant).filter((g) => g > 0).length;
}

function isRelevant(relevant: Relevance, key: string): boolean {
  return (relevant[key] ?? 0) > 0;
}

/** 상위 k개 안에서 찾은 관련 chunk 수 / 전체 관련 chunk 수. 관련 chunk가 없으면 정의되지 않으므로 호출 전에 걸러야 한다. */
export function recallAtK(ranked: string[], relevant: Relevance, k: number): number {
  const total = relevantCount(relevant);
  if (total === 0) throw new Error("관련 chunk가 없는 질문은 Recall을 정의할 수 없다");
  const hits = ranked.slice(0, k).filter((key) => isRelevant(relevant, key)).length;
  return hits / total;
}

/** 상위 k개 중 관련 chunk 비율. 결과가 k개보다 적어도 분모는 k다. */
export function precisionAtK(ranked: string[], relevant: Relevance, k: number): number {
  const hits = ranked.slice(0, k).filter((key) => isRelevant(relevant, key)).length;
  return hits / k;
}

/** 첫 관련 chunk 순위의 역수. 없으면 0. */
export function reciprocalRank(ranked: string[], relevant: Relevance): number {
  const index = ranked.findIndex((key) => isRelevant(relevant, key));
  return index === -1 ? 0 : 1 / (index + 1);
}

/** 이득은 등급 그대로(선형), 할인은 1/log2(순위+1). 이진 라벨에서는 일반적인 정의와 같다. */
export function ndcgAtK(ranked: string[], relevant: Relevance, k: number): number {
  const gain = (key: string) => Math.max(relevant[key] ?? 0, 0);
  const dcg = ranked
    .slice(0, k)
    .reduce((sum, key, i) => sum + gain(key) / Math.log2(i + 2), 0);
  const ideal = Object.values(relevant)
    .filter((g) => g > 0)
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((sum, g, i) => sum + g / Math.log2(i + 2), 0);
  return ideal === 0 ? 0 : dcg / ideal;
}

export interface EvalCase {
  id: string;
  query: string;
  relevant: Relevance;
}

export interface EvalOptions {
  /** 보고할 K 목록. 기본 [1, 3, 5, 10] */
  ks?: number[];
}

export interface CaseResult {
  caseId: string;
  strategy: string;
  rankedKeys: string[];
  recallAtK: Record<number, number>;
  precisionAtK: Record<number, number>;
  ndcgAtK: Record<number, number>;
  reciprocalRank: number;
  elapsedMs: number;
  /** 정답으로 라벨된 chunk 중 이번 검색 대상에 없는 개수. 0이 아니면 라벨과 코퍼스가 어긋난 것이다. */
  missingGold: number;
}

export interface EvalSummary {
  strategy: string;
  cases: number;
  recallAtK: Record<number, number>;
  precisionAtK: Record<number, number>;
  ndcgAtK: Record<number, number>;
  mrr: number;
  meanElapsedMs: number;
  maxElapsedMs: number;
  /** missingGold가 0이 아닌 질문 수 */
  casesWithMissingGold: number;
}

export interface EvalReport {
  summary: EvalSummary;
  perCase: CaseResult[];
}

type Corpus = TrailChunk[] | ((evalCase: EvalCase) => TrailChunk[]);

const DEFAULT_KS = [1, 3, 5, 10];

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * 한 Retriever를 질문 목록에 대해 순차 실행하고 지표를 계산한다.
 * 순차로 실행하는 이유는 지연시간 측정이 서로 간섭하지 않게 하기 위해서다.
 * `chunks`에 함수를 주면 질문마다 다른 검색 범위를 줄 수 있다(예: 현재 논문만 vs Trail 전체, docs/03 E3).
 * 메모리 사용량과 모델 실행 비용은 측정하지 않는다.
 */
export async function evaluateRetriever(
  retriever: Retriever,
  cases: EvalCase[],
  chunks: Corpus,
  options: EvalOptions = {}
): Promise<EvalReport> {
  const ks = [...(options.ks ?? DEFAULT_KS)].sort((a, b) => a - b);
  if (ks.length === 0 || ks.some((k) => !Number.isInteger(k) || k < 1)) {
    throw new RangeError(`ks는 1 이상의 정수 목록이어야 한다: ${ks.join(",")}`);
  }
  const topK = ks[ks.length - 1];
  const ids = new Set<string>();

  const perCase: CaseResult[] = [];
  for (const evalCase of cases) {
    if (ids.has(evalCase.id)) throw new Error(`질문 id가 중복된다: ${evalCase.id}`);
    ids.add(evalCase.id);
    if (relevantCount(evalCase.relevant) === 0) {
      throw new Error(`질문 ${evalCase.id}에 정답 chunk가 없다`);
    }

    const corpus = typeof chunks === "function" ? chunks(evalCase) : chunks;
    const corpusKeys = new Set(corpus.map(chunkKey));
    const result = await retriever.retrieve({ text: evalCase.query, topK }, corpus);
    const rankedKeys = result.contexts.map(chunkKey);

    const entries = <T>(fn: (k: number) => T) =>
      Object.fromEntries(ks.map((k) => [k, fn(k)])) as Record<number, T>;

    perCase.push({
      caseId: evalCase.id,
      strategy: result.strategy,
      rankedKeys,
      recallAtK: entries((k) => recallAtK(rankedKeys, evalCase.relevant, k)),
      precisionAtK: entries((k) => precisionAtK(rankedKeys, evalCase.relevant, k)),
      ndcgAtK: entries((k) => ndcgAtK(rankedKeys, evalCase.relevant, k)),
      reciprocalRank: reciprocalRank(rankedKeys, evalCase.relevant),
      elapsedMs: result.elapsedMs,
      missingGold: Object.entries(evalCase.relevant).filter(
        ([key, grade]) => grade > 0 && !corpusKeys.has(key)
      ).length,
    });
  }

  const avgAt = (pick: (c: CaseResult) => Record<number, number>) =>
    Object.fromEntries(ks.map((k) => [k, mean(perCase.map((c) => pick(c)[k]))])) as Record<
      number,
      number
    >;

  return {
    summary: {
      strategy: perCase[0]?.strategy ?? retriever.name,
      cases: perCase.length,
      recallAtK: avgAt((c) => c.recallAtK),
      precisionAtK: avgAt((c) => c.precisionAtK),
      ndcgAtK: avgAt((c) => c.ndcgAtK),
      mrr: mean(perCase.map((c) => c.reciprocalRank)),
      meanElapsedMs: mean(perCase.map((c) => c.elapsedMs)),
      maxElapsedMs: perCase.reduce((m, c) => Math.max(m, c.elapsedMs), 0),
      casesWithMissingGold: perCase.filter((c) => c.missingGold > 0).length,
    },
    perCase,
  };
}

/** 같은 질문·코퍼스·K로 여러 Retriever를 차례로 평가한다. 질문 수가 같은 조건에서 비교하기 위한 헬퍼다. */
export async function compareRetrievers(
  retrievers: Retriever[],
  cases: EvalCase[],
  chunks: Corpus,
  options: EvalOptions = {}
): Promise<EvalReport[]> {
  const reports: EvalReport[] = [];
  for (const retriever of retrievers) {
    reports.push(await evaluateRetriever(retriever, cases, chunks, options));
  }
  return reports;
}
