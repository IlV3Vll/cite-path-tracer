import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confirmedOnly,
  confirmNode,
  nodesAfterMerge,
  restartNodes,
  visitNode,
  type MembershipNode,
} from "../src/lib/chat/trailMembership.ts";
import { buildSnapshot, parseStoredSession } from "../src/lib/chat/chatSession.ts";

interface N extends MembershipNode {
  visitedAt: number;
}
const make = (paperId: string) => () => ({ paperId, visitedAt: 1 });

test("방문: 새 논문은 잠정 노드로 들어가고, 질문 없이 떠난 잠정 노드는 빠진다", () => {
  let nodes: N[] = [];
  nodes = visitNode(nodes, "A", make("A")).nodes;
  assert.deepEqual(nodes.map((n) => [n.paperId, n.tentative]), [["A", true]]);
  const second = visitNode(nodes, "B", make("B"));
  assert.deepEqual(second.nodes.map((n) => n.paperId), ["B"]); // A는 질문 없이 떠났다
  assert.equal(second.added?.paperId, "B");
});

test("확정: 질문하면 현재 논문이 확정되고, 이후 다른 논문으로 옮겨도 남는다", () => {
  let nodes: N[] = visitNode([], "A", make("A")).nodes;
  const c = confirmNode(nodes, "A");
  assert.equal(c.newlyConfirmed?.paperId, "A");
  assert.equal("tentative" in c.nodes[0], false);
  nodes = visitNode(c.nodes, "B", make("B")).nodes;
  assert.deepEqual(nodes.map((n) => [n.paperId, !!n.tentative]), [["A", false], ["B", true]]);
  // 두 번째 확정: 검색 범위는 A와 B
  const c2 = confirmNode(nodes, "B");
  assert.equal(c2.newlyConfirmed?.paperId, "B");
  assert.deepEqual(c2.nodes.map((n) => n.paperId), ["A", "B"]);
  assert.equal(confirmNode(c2.nodes, "B").newlyConfirmed, null); // 이미 확정
});

test("방문: 이미 확정된 논문으로 돌아와도 상태가 잠정으로 되돌아가지 않고, 다른 잠정 노드만 빠진다", () => {
  const confirmed: N[] = [{ paperId: "A", visitedAt: 1 }];
  const withB = visitNode(confirmed, "B", make("B")).nodes;
  const back = visitNode(withB, "A", make("A"));
  assert.deepEqual(back.nodes.map((n) => [n.paperId, !!n.tentative]), [["A", false]]);
  assert.equal(back.added, null);
});

test("방문: 같은 잠정 논문을 다시 등록해도 노드가 늘지 않는다", () => {
  const once = visitNode<N>([], "A", make("A")).nodes;
  const twice = visitNode(once, "A", make("A"));
  assert.equal(twice.nodes.length, 1);
  assert.equal(twice.added, null);
});

test("확정: 현재 논문이 목록에 없으면 아무것도 바꾸지 않는다", () => {
  const nodes: N[] = [{ paperId: "A", visitedAt: 1 }];
  const c = confirmNode(nodes, "Z");
  assert.equal(c.newlyConfirmed, null);
  assert.deepEqual(c.nodes, nodes);
});

test("세션 저장·복원: tentative가 저장되고, 필드가 없는 기존 기록은 확정으로 읽으며, 복원 때 잠정은 버린다", () => {
  const snap = buildSnapshot({
    conversationId: "c",
    turn: 0,
    messages: [{ id: "u1", role: "user", content: "q" }],
    trailNodes: [
      { paperId: "A", visitedAt: 1 },
      { paperId: "B", visitedAt: 2, tentative: true },
    ],
    now: 5,
  });
  const restored = parseStoredSession(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(restored?.trailNodes.map((n) => [n.paperId, n.tentative]), [["A", undefined], ["B", true]]);
  assert.deepEqual(confirmedOnly(restored!.trailNodes).map((n) => n.paperId), ["A"]);

  // 이 변경 전에 저장된 기록(tentative 없음)은 전부 확정이다.
  const legacy = parseStoredSession({ version: 1, conversationId: "c", turn: 0, messages: [], trailNodes: [{ paperId: "A", visitedAt: 1 }], savedAt: 0 });
  assert.deepEqual(confirmedOnly(legacy!.trailNodes).map((n) => n.paperId), ["A"]);
});

test("세션 저장: 메시지도 확정 노드도 없고 잠정 노드뿐이면 저장하지 않는다(복원 때 버려지므로)", () => {
  const tentative = [{ paperId: "A", visitedAt: 1, tentative: true as const }];
  assert.equal(buildSnapshot({ conversationId: "c", turn: 0, messages: [], trailNodes: tentative, now: 1 }), null);
  const confirmed = [{ paperId: "A", visitedAt: 1 }];
  assert.ok(buildSnapshot({ conversationId: "c", turn: 0, messages: [], trailNodes: confirmed, now: 1 }));
});

test("New Trail: 지금 읽는 논문은 잠정 노드로 남기고 나머지는 비운다", () => {
  const nodes: N[] = [
    { paperId: "A", visitedAt: 1 },
    { paperId: "B", visitedAt: 2 },
  ];
  const next = restartNodes(nodes, "B");
  assert.deepEqual(next.map((n) => [n.paperId, n.tentative]), [["B", true]]);
  assert.equal(nodes[1].tentative, undefined); // 원본은 바뀌지 않는다
  assert.deepEqual(restartNodes(nodes, ""), []);
  assert.deepEqual(restartNodes(nodes, "Z"), []);
  // 새 Trail의 첫 질문이 그 논문을 확정한다.
  assert.equal(confirmNode(next, "B").newlyConfirmed?.paperId, "B");
});

test("합치기: 이전 Trail의 확정 노드 뒤에 지금 읽는 논문이 잠정으로 붙는다", () => {
  const stored: N[] = [
    { paperId: "A", visitedAt: 1 },
    { paperId: "B", visitedAt: 2 },
  ];
  const current: N = { paperId: "C", visitedAt: 3, tentative: true };
  const merged = nodesAfterMerge(stored, current);
  assert.deepEqual(merged.map((n) => [n.paperId, n.tentative === true]), [["A", false], ["B", false], ["C", true]]);
  assert.equal(merged[2].visitedAt, 3);
  assert.equal(stored.length, 2); // 입력은 바꾸지 않는다
});

test("합치기: 지금 논문이 이미 그 Trail에 확정돼 있으면 확정 그대로 두고 중복하지 않는다", () => {
  const stored: N[] = [{ paperId: "A", visitedAt: 1 }, { paperId: "B", visitedAt: 2 }];
  const merged = nodesAfterMerge(stored, { paperId: "B", visitedAt: 9, tentative: true });
  assert.deepEqual(merged.map((n) => [n.paperId, n.tentative === true]), [["A", false], ["B", false]]);
  assert.equal(merged[1].visitedAt, 2);
});

test("합치기: 읽는 논문이 없으면 확정 노드만 남고, 저장된 잠정 노드는 버린다", () => {
  const stored: N[] = [{ paperId: "A", visitedAt: 1 }, { paperId: "X", visitedAt: 2, tentative: true }];
  assert.deepEqual(nodesAfterMerge(stored, undefined).map((n) => n.paperId), ["A"]);
});

test("옮기기: 지금 Trail에서 이미 확정한 논문도 옮긴 Trail에 없으면 잠정으로 붙는다", () => {
  const stored: N[] = [{ paperId: "A", visitedAt: 1 }];
  const currentConfirmed: N = { paperId: "C", visitedAt: 3 };
  const out = nodesAfterMerge(stored, currentConfirmed);
  assert.deepEqual(
    out.map((n) => [n.paperId, n.tentative === true]),
    [
      ["A", false],
      ["C", true],
    ]
  );
});
