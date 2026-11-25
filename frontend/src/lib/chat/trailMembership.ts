/**
 * Trail 멤버십: 방문만 한 논문은 잠정(tentative), 그 논문을 읽는 중에 질문을 보내면 확정(confirmed)이다.
 *
 * - 논문을 열면 본문 파싱 결과와 임베딩은 바로 캐시에 저장한다(논문 캐시는 Trail과 별개다).
 * - Trail 노드는 잠정으로 들어간다. 검색 범위는 Trail 노드 전체이므로, 잠정 노드는 지금 읽는 논문 하나뿐이어야 한다.
 *   그래서 다른 논문으로 옮겨 가면 질문 없이 떠난 잠정 노드는 Trail에서 빠진다(캐시된 논문 데이터는 지우지 않는다).
 * - 첫 질문(`confirm`)이 지금 읽는 논문을 확정한다. 확정된 노드는 이후 계속 Trail에 남는다.
 * - 이전 Trail로 합치기(D-6): 지금 Trail에 질문이 없을 때만 허용한다. 합치면 이전 Trail의 확정 노드에 지금 읽는 논문이 잠정으로 붙고,
 *   첫 질문이 이 논문을 확정한다(`canMergeIntoPrevious`, `nodesAfterMerge`).
 * - 저장된 세션을 복원할 때 잠정 노드는 버린다(질문 없이 닫힌 논문). `tentative` 필드가 없는 기존 저장 기록은 모두 확정으로 읽는다.
 */
export interface MembershipNode {
  paperId: string;
  /** true이면 방문만 했고 아직 질문하지 않은 논문. 없으면 확정이다. */
  tentative?: boolean;
}

/**
 * 논문을 열었을 때 노드 목록을 갱신한다. 현재 논문이 아닌 잠정 노드는 뺀다.
 * 이미 목록에 있으면 상태(확정/잠정)를 바꾸지 않는다. 새 논문이면 잠정으로 만든 노드를 끝에 붙인다.
 * `nodes`는 바꾸지 않고 새 배열을 돌려준다. `added`는 이번에 새로 붙은 노드다.
 */
export function visitNode<T extends MembershipNode>(
  nodes: readonly T[],
  paperId: string,
  create: () => Omit<T, "tentative">
): { nodes: T[]; added: T | null } {
  const kept = nodes.filter((n) => !n.tentative || n.paperId === paperId);
  if (kept.some((n) => n.paperId === paperId)) return { nodes: kept, added: null };
  const added = { ...create(), tentative: true } as T;
  return { nodes: [...kept, added], added };
}

/**
 * 질문을 보낼 때 현재 논문 노드를 확정한다. `newlyConfirmed`는 이번에 잠정에서 확정으로 바뀐 노드다.
 * 현재 논문이 목록에 없으면(등록 전) 그대로 돌려준다.
 */
export function confirmNode<T extends MembershipNode>(
  nodes: readonly T[],
  paperId: string
): { nodes: T[]; newlyConfirmed: T | null } {
  let newlyConfirmed: T | null = null;
  const next = nodes.map((n) => {
    if (n.paperId !== paperId || !n.tentative) return n;
    const { tentative: _drop, ...rest } = n;
    newlyConfirmed = rest as unknown as T;
    return newlyConfirmed;
  });
  return { nodes: next, newlyConfirmed };
}

/**
 * "New Trail"로 새 탐색을 시작할 때의 노드 목록. 지금 읽는 논문은 새 Trail에도 들어가야 하므로(논문 페이지는 그대로 열려 있고
 * 다시 등록되지 않는다) 잠정 노드로 남기고, 나머지는 비운다. 첫 질문이 이 논문을 확정한다.
 */
export function restartNodes<T extends MembershipNode>(nodes: readonly T[], activePaperId: string): T[] {
  const current = nodes.find((n) => n.paperId === activePaperId);
  return current ? [{ ...current, tentative: true }] : [];
}

/** 저장된 노드 중 확정된 것만 남긴다(세션 복원용). */
export function confirmedOnly<T extends MembershipNode>(nodes: readonly T[]): T[] {
  return nodes.filter((n) => !n.tentative);
}

/**
 * 이전 Trail로 합칠 수 있는지(D-6). 지금 Trail에 질문이 하나라도 있으면 합칠 수 없다.
 * 질문 없이 논문만 열어 둔 Trail은 버려도 잃는 것이 없다.
 */
export function canMergeIntoPrevious(messages: readonly { role: string }[]): boolean {
  return !messages.some((m) => m.role === "user");
}

/**
 * 이전 Trail로 합친 뒤의 노드 목록: 그 Trail의 확정 노드 + 지금 읽는 논문. 지금 논문이 이미 그 Trail에 있으면 그대로 두고,
 * 없으면 잠정으로 끝에 붙인다(첫 질문이 확정한다). 지금 읽는 논문이 없으면(`current`가 undefined) 확정 노드만 남는다.
 */
export function nodesAfterMerge<T extends MembershipNode>(stored: readonly T[], current: T | undefined): T[] {
  const confirmed = confirmedOnly(stored);
  if (!current) return confirmed;
  return visitNode(confirmed, current.paperId, () => {
    const { tentative: _drop, ...rest } = current;
    return rest as Omit<T, "tentative">;
  }).nodes;
}
