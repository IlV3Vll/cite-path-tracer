/** SSE 이벤트 하나. 서버 계약(docs/02 §2.9): chunk, done, error, 그리고 `/v1/plan`의 plan. */
export type ChatEvent =
  | { kind: "plan"; plan: unknown }
  | { kind: "chunk"; text: string }
  | { kind: "done" }
  | { kind: "error"; message: string };

/**
 * 버퍼에서 완성된 SSE 블록("\n\n"로 끝남)을 읽어 이벤트로 바꾼다. 완성되지 않은 꼬리는 rest로 돌려준다.
 * 알 수 없는 JSON이나 모르는 필드는 무시한다.
 */
export function consumeSse(buffer: string): { events: ChatEvent[]; rest: string } {
  const blocks = buffer.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: ChatEvent[] = [];
  for (const block of blocks) {
    const line = block.trim();
    if (!line.startsWith("data:")) continue;
    const json = line.replace(/^data:\s*/, "");
    if (!json) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.error === "string") events.push({ kind: "error", message: obj.error });
    else if (typeof obj.chunk === "string") events.push({ kind: "chunk", text: obj.chunk });
    else if (typeof obj.plan === "object" && obj.plan !== null) events.push({ kind: "plan", plan: obj.plan });
    else if (obj.done === true) events.push({ kind: "done" });
  }
  return { events, rest };
}
