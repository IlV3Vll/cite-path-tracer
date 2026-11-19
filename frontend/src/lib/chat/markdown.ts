/*
 * 답변 본문용 최소 마크다운 파서. 순수 로직이며 브라우저·Svelte에 의존하지 않는다(런타임 import는 citations.ts뿐).
 * 외부 라이브러리 없이 모델 답변에 자주 나오는 것만 다룬다: 문단, 제목(#), 글머리·번호 목록(들여쓰기 중첩),
 * 코드 블록(```), 인용(>), **굵게**, *기울임*, `코드`, [글자](http(s) 주소).
 * 지원하지 않는 것(표, 이미지, HTML, 수식, _밑줄_ 기울임)은 입력 글자 그대로 둔다.
 *
 * 결과는 HTML 문자열이 아니라 노드 트리다. 화면은 이를 Svelte 요소로 그리므로 모델이 만든 글자가 HTML로 해석되지 않는다.
 * 스트리밍 중에는 닫히지 않은 `**` 같은 표시가 있을 수 있는데, 그대로 글자로 두었다가 닫히면 바뀐다.
 * `[근거 T1E1]` 표시는 마크다운 처리 전에 떼어 두었다가 같은 자리에 cite 노드로 되돌린다
 * (`**…[근거 T1E1]**`처럼 굵은 글씨 안에 있어도 표시가 깨지지 않는다).
 */

import { splitCitations } from "./citations.ts";

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "cite"; evidenceId: string };

export interface ListItem {
  children: InlineNode[];
  /** 이 항목 아래에 들여쓴 하위 목록 */
  sublists: ListBlock[];
}

export interface ListBlock {
  type: "list";
  ordered: boolean;
  /** 번호 목록의 시작 번호 */
  start: number;
  items: ListItem[];
}

export type Block =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: number; children: InlineNode[] }
  | { type: "code"; text: string; lang: string }
  | { type: "quote"; children: InlineNode[] }
  | ListBlock;

// ---------------------------------------------------------------------------
// 근거 표시 보호
// ---------------------------------------------------------------------------

/** 사용자 글자에 나올 수 없는 사설 영역 문자로 근거 표시 자리를 표시한다. */
const OPEN = "";
const CLOSE = "";
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");

function protectCitations(text: string): { text: string; ids: string[] } {
  const ids: string[] = [];
  const stripped = text.split(OPEN).join("").split(CLOSE).join("");
  let out = "";
  for (const seg of splitCitations(stripped)) {
    if (seg.kind === "text") out += seg.text;
    else out += `${OPEN}${ids.push(seg.evidenceId) - 1}${CLOSE}`;
  }
  return { text: out, ids };
}

/** 글자 노드 안의 자리 표시를 cite 노드로 되돌린다. */
function restoreCitations(text: string, ids: string[]): InlineNode[] {
  const nodes: InlineNode[] = [];
  let last = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    const start = m.index ?? 0;
    if (start > last) nodes.push({ type: "text", text: text.slice(last, start) });
    const id = ids[Number(m[1])];
    if (id) nodes.push({ type: "cite", evidenceId: id });
    last = start + m[0].length;
  }
  if (last < text.length) nodes.push({ type: "text", text: text.slice(last) });
  return nodes;
}

/** 코드 안에서는 근거 표시를 배지로 바꾸지 않고 원래 글자로 돌려 둔다. */
function literalCitations(text: string, ids: string[]): string {
  return text.replace(PLACEHOLDER, (_, n: string) => (ids[Number(n)] ? `[근거 ${ids[Number(n)]}]` : ""));
}

// ---------------------------------------------------------------------------
// 인라인
// ---------------------------------------------------------------------------

const HTTP_URL = /^https?:\/\/[^\s<>"'()]+$/i;

/** 문장 부호 앞에서도 닫히는 인라인 규칙을 앞에서부터 한 번씩 적용한다. */
function parseInline(text: string, ids: string[]): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) {
      nodes.push(...restoreCitations(buffer, ids));
      buffer = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);

    // `코드`
    if (rest[0] === "`") {
      const end = rest.indexOf("`", 1);
      if (end > 1) {
        flush();
        nodes.push({ type: "code", text: literalCitations(rest.slice(1, end), ids) });
        i += end + 1;
        continue;
      }
    }

    // **굵게**
    if (rest.startsWith("**") && /^\*\*(?=\S)/.test(rest)) {
      const m = /^\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*/.exec(rest);
      if (m) {
        flush();
        nodes.push({ type: "strong", children: parseInline(m[1], ids) });
        i += m[0].length;
        continue;
      }
    }

    // *기울임* (곱셈 기호 같은 `2 * 3`은 공백 때문에 걸리지 않는다)
    if (rest[0] === "*" && rest[1] !== "*" && !/\w/.test(text[i - 1] ?? "")) {
      const m = /^\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![*\w])/.exec(rest);
      if (m) {
        flush();
        nodes.push({ type: "em", children: parseInline(m[1], ids) });
        i += m[0].length;
        continue;
      }
    }

    // [글자](https://…)
    if (rest[0] === "[") {
      const m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(rest);
      if (m && HTTP_URL.test(m[2])) {
        flush();
        nodes.push({ type: "link", href: m[2], children: parseInline(m[1], ids) });
        i += m[0].length;
        continue;
      }
    }

    buffer += text[i];
    i++;
  }
  flush();
  return nodes;
}

// ---------------------------------------------------------------------------
// 블록
// ---------------------------------------------------------------------------

const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

interface RawItem {
  indent: number;
  ordered: boolean;
  start: number;
  text: string;
}

/** 들여쓰기로 중첩된 목록 항목을 트리로 묶는다. */
function buildList(items: RawItem[], ids: string[]): ListBlock {
  const root: ListBlock = { type: "list", ordered: items[0].ordered, start: items[0].start, items: [] };
  const stack: Array<{ indent: number; list: ListBlock }> = [{ indent: items[0].indent, list: root }];

  for (const raw of items) {
    while (stack.length > 1 && raw.indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];

    if (raw.indent > top.indent) {
      const parent = top.list.items[top.list.items.length - 1];
      if (parent) {
        const sub: ListBlock = { type: "list", ordered: raw.ordered, start: raw.start, items: [] };
        parent.sublists.push(sub);
        stack.push({ indent: raw.indent, list: sub });
        top = stack[stack.length - 1];
      }
    }
    top.list.items.push({ children: parseInline(raw.text, ids), sublists: [] });
  }
  return root;
}

/** 답변 본문을 블록 목록으로 바꾼다. 빈 입력이면 빈 배열이다. */
export function parseMarkdown(source: string): Block[] {
  const { text, ids } = protectCitations(source.replace(/\r\n?/g, "\n"));
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n"), ids) });
      paragraph = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = FENCE.exec(line);
    if (fence) {
      flushParagraph();
      const code: string[] = [];
      i++;
      // 닫는 ```가 아직 없으면(스트리밍 중) 끝까지를 코드로 본다.
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++]);
      blocks.push({ type: "code", text: literalCitations(code.join("\n"), ids), lang: fence[1] });
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2], ids) });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      flushParagraph();
      const raws: RawItem[] = [];
      for (; i < lines.length; i++) {
        const m = LIST_ITEM.exec(lines[i]);
        if (!m) {
          // 목록 항목 사이의 빈 줄 하나는 같은 목록으로 본다.
          if (lines[i].trim() === "" && i + 1 < lines.length && LIST_ITEM.test(lines[i + 1])) continue;
          break;
        }
        const marker = m[2];
        const item: RawItem = {
          indent: Math.floor(m[1].replace(/\t/g, "    ").length / 2),
          ordered: /\d/.test(marker),
          start: /\d/.test(marker) ? Number.parseInt(marker, 10) : 1,
          text: m[3],
        };
        // 같은 들여쓰기에서 글머리 ↔ 번호로 종류가 바뀌면 새 목록이다.
        if (raws.length > 0 && item.indent <= raws[0].indent && item.ordered !== raws[0].ordered) break;
        raws.push(item);
      }
      i--;
      blocks.push(buildList(raws, ids));
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote) {
      flushParagraph();
      const quoted: string[] = [quote[1]];
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1])) quoted.push(QUOTE.exec(lines[++i])![1]);
      blocks.push({ type: "quote", children: parseInline(quoted.join("\n"), ids) });
      continue;
    }

    paragraph.push(line);
  }
  flushParagraph();
  return blocks;
}
