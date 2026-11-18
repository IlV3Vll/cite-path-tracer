import { MAX_EVIDENCE } from "./chatPayload.ts";
import { chunkKey, type RetrievedContext } from "../retrieval/types.ts";

/*
 * 서버가 돌려준 검색 계획(`/v1/plan`, docs/02 §2.9)을 검증하고 로컬 검색에 적용하는 순수 로직.
 * 브라우저·IndexedDB·모델에 의존하지 않는다(검색 함수는 주입). Node 테스트 러너가 그대로 불러올 수 있게
 * 런타임 import는 `.ts` 확장자의 순수 모듈만 쓴다.
 *
 * 계획은 신뢰하지 않는 입력이다: 모양이 틀리면 null을 돌려주고 호출 측이 기존 검색(질문 그대로 top-5)으로 대체한다.
 */

export const MAX_PLAN_QUERIES = 4;
export const MAX_QUERY_CHARS = 500;
/** 서버가 k를 주지 않거나 이상한 값을 줄 때의 값. 기존 `LOCAL_SEARCH_TOP_K`와 같다. */
export const DEFAULT_QUERY_K = 5;
/** scope가 global인 질의에 붙이는 초록 chunk 수의 상한. 임시 값이며 튜닝하지 않았다. */
export const GLOBAL_ABSTRACT_MAX = 3;

export type PlanAction = "retrieve" | "no_retrieval";
export type PlanScope = "local" | "global";

export interface PlanQuery {
  id: string;
  text: string;
  scope: PlanScope;
  k: number;
}

export interface QueryPlan {
  action: PlanAction;
  queries: PlanQuery[];
  reason: string;
}

export function parsePlan(value: unknown): QueryPlan | null {
  if (typeof value !== "object" || value === null) return null;
  const obj = value as Record<string, unknown>;
  const reason = typeof obj.reason === "string" ? obj.reason : "";
  if (obj.action === "no_retrieval") return { action: "no_retrieval", queries: [], reason };
  if (obj.action !== "retrieve" || !Array.isArray(obj.queries)) return null;

  const queries: PlanQuery[] = [];
  const seen = new Set<string>();
  for (const raw of obj.queries) {
    if (typeof raw !== "object" || raw === null) continue;
    const q = raw as Record<string, unknown>;
    if (typeof q.text !== "string") continue;
    const text = q.text.trim().slice(0, MAX_QUERY_CHARS);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const k =
      typeof q.k === "number" && Number.isInteger(q.k) && q.k >= 1
        ? Math.min(q.k, MAX_EVIDENCE)
        : DEFAULT_QUERY_K;
    queries.push({
      id: typeof q.id === "string" && q.id ? q.id : `q${queries.length + 1}`,
      text,
      scope: q.scope === "global" ? "global" : "local",
      k,
    });
    if (queries.length === MAX_PLAN_QUERIES) break;
  }
  if (queries.length === 0) return null;
  return { action: "retrieve", queries, reason };
}

/**
 * 질의별 결과(각각 순위순)를 순위 교대로 합친다: 1위끼리, 2위끼리 … 차례로 한 건씩 꺼낸다.
 * 같은 chunk는 한 번만 담고(먼저 나온 쪽이 유지), `limit`건에서 멈춘다. 합친 뒤 rank는 합친 순서로 다시 매긴다.
 */
export function mergeByRank(
  lists: RetrievedContext[][],
  limit: number = MAX_EVIDENCE
): RetrievedContext[] {
  const merged: RetrievedContext[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest && merged.length < limit; i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item) continue;
      const key = chunkKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...item, rank: merged.length + 1 });
      if (merged.length >= limit) break;
    }
  }
  return merged;
}

interface AbstractCandidate {
  paperId: string;
  chunkId: string;
  section?: string;
  text: string;
  referenceIds: string[];
}

/**
 * 논문 전체를 묻는 질의(scope global)에 붙일 초록 chunk. 섹션 제목이 Abstract인 chunk를 `paperOrder` 순서
 * (현재 읽는 논문을 앞에 둔다)로 최대 `max`건 고른다. 검색 점수가 없으므로 score는 0이고 source로 표시한다.
 */
export function selectAbstractContexts(
  chunks: AbstractCandidate[],
  paperOrder: string[],
  max: number = GLOBAL_ABSTRACT_MAX
): RetrievedContext[] {
  const order = new Map(paperOrder.map((id, i) => [id, i]));
  const picked = chunks
    .map((c, index) => ({ c, index }))
    .filter(({ c }) => /^\s*abstract\s*$/i.test(c.section ?? "") && c.text.trim().length > 0)
    .sort(
      (a, b) =>
        (order.get(a.c.paperId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.c.paperId) ?? Number.MAX_SAFE_INTEGER) || a.index - b.index
    )
    .slice(0, max);
  return picked.map(({ c }, i) => ({
    paperId: c.paperId,
    chunkId: c.chunkId,
    text: c.text,
    sectionHeading: c.section,
    referenceIds: c.referenceIds,
    score: 0,
    rank: i + 1,
    source: "abstract" as const,
  }));
}

export interface PlanSearchDeps {
  /** 질의 하나를 로컬 검색해 순위순으로 돌려준다. */
  retrieve: (text: string, k: number) => Promise<RetrievedContext[]>;
  /** scope가 global인 질의 앞에 붙일 초록 근거(미리 고른 것). */
  abstracts: RetrievedContext[];
}

export interface PlanSearchResult {
  contexts: RetrievedContext[];
  /** 질의별 검색 건수(초록 제외). 추적·평가용이며 서버로 보내지 않는다. */
  perQuery: Array<{ id: string; text: string; scope: PlanScope; k: number; found: number }>;
}

/** 계획의 질의를 차례로 로컬 검색해 합친다. 총 근거 수는 `limit`(기본 MAX_EVIDENCE)를 넘지 않는다. */
export async function executePlan(
  plan: QueryPlan,
  deps: PlanSearchDeps,
  limit: number = MAX_EVIDENCE
): Promise<PlanSearchResult> {
  const lists: RetrievedContext[][] = [];
  const perQuery: PlanSearchResult["perQuery"] = [];
  for (const query of plan.queries) {
    const found = await deps.retrieve(query.text, query.k);
    perQuery.push({ id: query.id, text: query.text, scope: query.scope, k: query.k, found: found.length });
    lists.push(query.scope === "global" ? [...deps.abstracts, ...found] : found);
  }
  return { contexts: mergeByRank(lists, limit), perQuery };
}
