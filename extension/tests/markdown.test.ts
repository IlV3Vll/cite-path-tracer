import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdown, type Block, type InlineNode } from "../src/lib/chat/markdown.ts";

const t = (text: string): InlineNode => ({ type: "text", text });
const para = (...children: InlineNode[]): Block => ({ type: "paragraph", children });

test("빈 입력은 빈 배열", () => {
  assert.deepEqual(parseMarkdown(""), []);
  assert.deepEqual(parseMarkdown("\n \n"), []);
});

test("굵게·기울임·코드·링크를 인라인으로 푼다", () => {
  assert.deepEqual(parseMarkdown("a **b** *c* `d` [e](https://x.org/p?q=1) f"), [
    para(
      t("a "),
      { type: "strong", children: [t("b")] },
      t(" "),
      { type: "em", children: [t("c")] },
      t(" "),
      { type: "code", text: "d" },
      t(" "),
      { type: "link", href: "https://x.org/p?q=1", children: [t("e")] },
      t(" f"),
    ),
  ]);
});

test("닫히지 않은 표시, 곱셈 기호, http(s)가 아닌 링크, HTML은 글자 그대로 둔다", () => {
  assert.deepEqual(parseMarkdown("**아직 안 닫힘"), [para(t("**아직 안 닫힘"))]);
  assert.deepEqual(parseMarkdown("2 * 3 * 4"), [para(t("2 * 3 * 4"))]);
  assert.deepEqual(parseMarkdown("d_model과 x_i"), [para(t("d_model과 x_i"))]);
  assert.deepEqual(parseMarkdown("[x](javascript:alert(1))"), [para(t("[x](javascript:alert(1))"))]);
  assert.deepEqual(parseMarkdown("<b>x</b> <script>1</script>"), [para(t("<b>x</b> <script>1</script>"))]);
});

test("근거 표시는 굵은 글씨 안에서도 cite 노드로 남고, 코드 안에서는 원래 글자로 돌아온다", () => {
  assert.deepEqual(parseMarkdown("**결과 [근거 T1E1, T1E2]** 끝 [근거 T2E3]"), [
    para(
      { type: "strong", children: [t("결과 "), { type: "cite", evidenceId: "T1E1" }, { type: "cite", evidenceId: "T1E2" }] },
      t(" 끝 "),
      { type: "cite", evidenceId: "T2E3" },
    ),
  ]);
  assert.deepEqual(parseMarkdown("`[근거 T1E1]`"), [para({ type: "code", text: "[근거 T1E1]" })]);
  // 모델이 사설 영역 문자를 끼워 넣어도 자리 표시로 오인하지 않는다.
  assert.deepEqual(parseMarkdown("0"), [para(t("0"))]);
});

test("문단은 빈 줄로 나뉘고 같은 문단 안의 줄바꿈은 글자로 남는다", () => {
  assert.deepEqual(parseMarkdown("첫 줄\n둘째 줄\n\n새 문단"), [para(t("첫 줄\n둘째 줄")), para(t("새 문단"))]);
});

test("제목과 인용", () => {
  assert.deepEqual(parseMarkdown("## 결론\n> 인용 1\n> 인용 2"), [
    { type: "heading", level: 2, children: [t("결론")] },
    { type: "quote", children: [t("인용 1\n인용 2")] },
  ]);
});

test("목록: 글머리·번호·들여쓰기 중첩, 항목 사이 빈 줄 하나는 같은 목록", () => {
  assert.deepEqual(parseMarkdown("- a\n  - a1\n  - a2\n- b\n\n- c"), [
    {
      type: "list",
      ordered: false,
      start: 1,
      items: [
        { children: [t("a")], sublists: [{ type: "list", ordered: false, start: 1, items: [{ children: [t("a1")], sublists: [] }, { children: [t("a2")], sublists: [] }] }] },
        { children: [t("b")], sublists: [] },
        { children: [t("c")], sublists: [] },
      ],
    },
  ]);
  const ordered = parseMarkdown("3. x\n4. y");
  assert.equal(ordered[0].type, "list");
  assert.equal((ordered[0] as { start: number }).start, 3);
  // 목록 앞 문단은 목록과 분리된다.
  assert.deepEqual(parseMarkdown("설명\n- a").map((b) => b.type), ["paragraph", "list"]);
});

test("코드 블록은 안의 마크다운을 풀지 않고, 닫는 줄이 없어도(스트리밍 중) 끝까지 코드로 본다", () => {
  assert.deepEqual(parseMarkdown("```python\nx = **1**\n```\n다음"), [
    { type: "code", text: "x = **1**", lang: "python" },
    para(t("다음")),
  ]);
  assert.deepEqual(parseMarkdown("```\nabc"), [{ type: "code", text: "abc", lang: "" }]);
});

test("글머리 목록 바로 뒤에 번호 목록이 오면 별개의 목록이다", () => {
  const blocks = parseMarkdown("- a\n- b\n\n1. 첫째\n2. 둘째");
  assert.deepEqual(blocks.map((b) => (b.type === "list" ? (b.ordered ? "ol" : "ul") : b.type)), ["ul", "ol"]);
  // 하위 목록이 다른 종류인 것은 중첩으로 남는다.
  const nested = parseMarkdown("1. 가\n   - 가1");
  assert.equal(nested.length, 1);
});

// ---- 표 ----

import { texToNodes } from "../src/lib/chat/markdown.ts";

test("표: 머리글·정렬·행을 인식하고 셀 안 인라인을 처리한다", () => {
  const src = ["| 항목 | Base | Big |", "|---|---:|:--:|", "| 층 수 | 6 | **6** |", "| 헤드 수 | 8 | 16 |"].join("\n");
  const [t] = parseMarkdown(src);
  assert.equal(t.type, "table");
  if (t.type !== "table") return;
  assert.deepEqual(t.align, [null, "right", "center"]);
  assert.equal(t.header.length, 3);
  assert.deepEqual(t.header[1], [{ type: "text", text: "Base" }]);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][2][0].type, "strong");
});

test("표: 앞뒤 파이프 없는 형식, 열 수 보정, 표 뒤 문단", () => {
  const src = ["a | b", "--- | ---", "1 |", "2 | 3 | 4", "", "표 아래 문장"].join("\n");
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, "table");
  if (blocks[0].type !== "table") return;
  assert.equal(blocks[0].rows[0].length, 2); // 모자란 칸은 빈 칸
  assert.deepEqual(blocks[0].rows[0][1], []);
  assert.equal(blocks[0].rows[1].length, 2); // 넘치는 칸은 버림
  assert.equal(blocks[1].type, "paragraph");
});

test("표: 구분 줄이 없으면(스트리밍 중) 문단이고, 이스케이프한 파이프는 셀 글자다", () => {
  assert.equal(parseMarkdown("| a | b |")[0].type, "paragraph");
  assert.equal(parseMarkdown("| a | b |\n|---|")[0].type, "paragraph"); // 열 수가 맞지 않는다
  const [t] = parseMarkdown("| x |\n|---|\n| a \\| b |");
  assert.equal(t.type, "table");
  if (t.type === "table") assert.deepEqual(t.rows[0][0], [{ type: "text", text: "a | b" }]);
});

test("표: 셀 안 근거 표시는 cite 노드로 남고 문단 속 파이프는 표가 아니다", () => {
  const [t] = parseMarkdown("| 값 |\n|---|\n| 6 [근거 T1E2] |");
  assert.equal(t.type, "table");
  if (t.type === "table") assert.ok(t.rows[0][0].some((n) => n.type === "cite"));
  assert.equal(parseMarkdown("a | b\n다음 줄")[0].type, "paragraph");
});

// ---- 수식·이스케이프 ----

test("수식: \\( … \\)의 아래첨자·\\text·그리스 문자를 글자로 푼다", () => {
  const [p] = parseMarkdown("차원 \\(d_{\\text{model}}\\)과 \\(d_k, d_v\\) 그리고 \\(\\alpha^2 \\times 3\\)");
  assert.equal(p.type, "paragraph");
  if (p.type !== "paragraph") return;
  const maths = p.children.filter((n) => n.type === "math");
  assert.equal(maths.length, 3);
  assert.deepEqual(maths[0].type === "math" && maths[0].children, [
    { type: "text", text: "d" },
    { type: "sub", children: [{ type: "text", text: "model" }] },
  ]);
  assert.deepEqual(maths[2].type === "math" && maths[2].children, [
    { type: "text", text: "α" },
    { type: "sup", children: [{ type: "text", text: "2" }] },
    { type: "text", text: " × 3" },
  ]);
});

test("수식: 분수·제곱근·\\[ \\] 표시, 지원하지 않는 명령은 원문 그대로", () => {
  assert.deepEqual(texToNodes("\\frac{a}{b}"), [{ type: "text", text: "(a)/(b)" }]);
  assert.deepEqual(texToNodes("\\sqrt{d_k}"), [
    { type: "text", text: "√(d" },
    { type: "sub", children: [{ type: "text", text: "k" }] },
    { type: "text", text: ")" },
  ]);
  assert.equal(texToNodes("\\begin{matrix} a \\end{matrix}"), null);
  assert.equal(texToNodes("a_{b"), null); // 닫히지 않음
  const [p] = parseMarkdown("식 \\[x_1\\] 과 \\(\\begin{matrix}a\\end{matrix}\\)");
  if (p.type !== "paragraph") throw new Error("문단이어야 한다");
  assert.equal(p.children.filter((n) => n.type === "math").length, 1);
  assert.ok(p.children.some((n) => n.type === "text" && n.text.includes("\\(\\begin{matrix}")));
});

test("수식: 닫히지 않은 \\(는 글자로 남고, 코드 안과 이스케이프는 건드리지 않는다", () => {
  const [open] = parseMarkdown("값 \\(d_k");
  if (open.type !== "paragraph") throw new Error("문단이어야 한다");
  assert.deepEqual(open.children, [{ type: "text", text: "값 \\(d_k" }]);
  const [code] = parseMarkdown("`\\(d_k\\)`");
  if (code.type !== "paragraph") throw new Error("문단이어야 한다");
  assert.deepEqual(code.children, [{ type: "code", text: "\\(d_k\\)" }]);
  const [esc] = parseMarkdown("\\*Big 행에서 \\_ 와 5 \\| 6");
  if (esc.type !== "paragraph") throw new Error("문단이어야 한다");
  assert.deepEqual(esc.children, [{ type: "text", text: "*Big 행에서 _ 와 5 | 6" }]);
});
