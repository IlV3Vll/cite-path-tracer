/*
 * 답변 본문용 최소 마크다운 파서. 순수 로직이며 브라우저·Svelte에 의존하지 않는다(런타임 import는 citations.ts뿐).
 * 외부 라이브러리 없이 모델 답변에 자주 나오는 것만 다룬다: 문단, 제목(#), 글머리·번호 목록(들여쓰기 중첩),
 * 코드 블록(```), 인용(>), 표(| 머리글 |, |---|), **굵게**, *기울임*, `코드`, [글자](http(s) 주소), 역슬래시 이스케이프(\*),
 * 그리고 `\( … \)`·`\[ … \]` 안의 간단한 LaTeX(아래첨자·위첨자·그리스 문자·\text{}·\frac 등)를 글자로 풀어 쓰는 것.
 * 지원하지 않는 것(이미지, HTML, 복잡한 수식, _밑줄_ 기울임, `$…$` 수식)은 입력 글자 그대로 둔다.
 * 수식은 렌더링이 아니라 읽을 수 있는 글자로의 변환이다. 변환하지 못하는 명령이 하나라도 있으면 원문을 그대로 보인다.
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
  | { type: "sub"; children: InlineNode[] }
  | { type: "sup"; children: InlineNode[] }
  | { type: "math"; children: InlineNode[] }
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

export type TableAlign = "left" | "right" | "center" | null;

export interface TableBlock {
  type: "table";
  header: InlineNode[][];
  align: TableAlign[];
  rows: InlineNode[][][];
}

export type Block =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: number; children: InlineNode[] }
  | { type: "code"; text: string; lang: string }
  | { type: "quote"; children: InlineNode[] }
  | TableBlock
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
// 간단한 LaTeX → 글자
// ---------------------------------------------------------------------------

const TEX_SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ",
  chi: "χ", psi: "ψ", omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Pi: "Π", Sigma: "Σ",
  Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  times: "×", cdot: "·", div: "÷", pm: "±", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠",
  approx: "≈", sim: "∼", propto: "∝", infty: "∞", to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒",
  in: "∈", ldots: "…", dots: "…", cdots: "…", sum: "∑", prod: "∏", partial: "∂", nabla: "∇",
  log: "log", ln: "ln", exp: "exp", max: "max", min: "min", sin: "sin", cos: "cos", softmax: "softmax",
  "{": "{", "}": "}", "%": "%", "&": "&", "#": "#", _: "_", $: "$",
};
const TEX_SPACES = new Set([",", ";", ":", "!", " ", "quad", "qquad"]);
const TEX_TEXT = new Set(["text", "mathrm", "mathbf", "mathit", "mathcal", "mathbb", "operatorname", "textbf", "textit", "boldsymbol"]);
const TEX_DROP = new Set(["left", "right", "big", "Big", "bigg", "Bigg"]);

/**
 * 간단한 LaTeX를 인라인 노드로 바꾼다. 지원하지 않는 명령·환경이 있으면 null(원문을 그대로 보인다).
 * 아래첨자·위첨자는 sub·sup 노드, 나머지는 글자다. 분수는 `(a)/(b)`, 제곱근은 `√(x)`로 쓴다.
 */
export function texToNodes(src: string): InlineNode[] | null {
  let pos = 0;

  const readName = (): string => {
    const m = /^[A-Za-z]+/.exec(src.slice(pos));
    if (m) {
      pos += m[0].length;
      return m[0];
    }
    return src[pos++] ?? "";
  };

  /** 중괄호 묶음 하나(`{…}`) 또는 한 글자·한 명령. */
  const atom = (): InlineNode[] | null => {
    while (src[pos] === " ") pos++;
    if (pos >= src.length) return null;
    if (src[pos] === "{") {
      pos++;
      const inner = seq(true);
      if (inner === null || src[pos] !== "}") return null;
      pos++;
      return inner;
    }
    return one();
  };

  /** 글자 하나 또는 명령 하나. 첨자 처리는 호출한 쪽에서 한다. */
  const one = (): InlineNode[] | null => {
    const ch = src[pos];
    if (ch === "\\") {
      pos++;
      const name = readName();
      if (TEX_SPACES.has(name)) return [{ type: "text", text: " " }];
      if (TEX_DROP.has(name)) return [];
      if (name === "\\") return [{ type: "text", text: " " }];
      if (TEX_TEXT.has(name)) return atom();
      if (name === "frac") {
        const a = atom();
        const b = atom();
        if (!a || !b) return null;
        return [{ type: "text", text: "(" }, ...a, { type: "text", text: ")/(" }, ...b, { type: "text", text: ")" }];
      }
      if (name === "sqrt") {
        const a = atom();
        if (!a) return null;
        return [{ type: "text", text: "√(" }, ...a, { type: "text", text: ")" }];
      }
      const sym = TEX_SYMBOLS[name];
      return sym === undefined ? null : [{ type: "text", text: sym }];
    }
    if (ch === "{" || ch === "}" || ch === "^" || ch === "_" || ch === "$") return null;
    pos++;
    return [{ type: "text", text: ch }];
  };

  const seq = (insideBraces: boolean): InlineNode[] | null => {
    const out: InlineNode[] = [];
    while (pos < src.length) {
      const ch = src[pos];
      if (ch === "}") return insideBraces ? mergeText(out) : null;
      if (ch === "_" || ch === "^") {
        pos++;
        const arg = atom();
        if (!arg) return null;
        out.push({ type: ch === "_" ? "sub" : "sup", children: arg });
        continue;
      }
      const node = ch === "{" ? atom() : one();
      if (!node) return null;
      out.push(...node);
    }
    return insideBraces ? null : mergeText(out);
  };

  return seq(false);
}

/** 이웃한 글자 노드를 하나로 합친다. */
function mergeText(nodes: InlineNode[]): InlineNode[] {
  const merged: InlineNode[] = [];
  for (const n of nodes) {
    const prev = merged[merged.length - 1];
    if (n.type === "text" && prev?.type === "text") prev.text += n.text;
    else merged.push(n);
  }
  return merged;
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

    // \( 수식 \) · \[ 수식 \] (변환하지 못하면 원문 그대로 둔다)
    if (rest[0] === "\\" && (rest[1] === "(" || rest[1] === "[")) {
      const m = rest[1] === "(" ? /^\\\(([\s\S]+?)\\\)/.exec(rest) : /^\\\[([\s\S]+?)\\\]/.exec(rest);
      if (m) {
        const converted = texToNodes(literalCitations(m[1], ids).trim());
        if (converted && converted.length > 0) {
          flush();
          nodes.push({ type: "math", children: converted });
          i += m[0].length;
          continue;
        }
      }
    }

    // 역슬래시 이스케이프(\* \_ 등). 괄호는 수식 표시와 겹치므로 제외한다.
    if (rest[0] === "\\" && /^\\[\\`*_{}#+\-.!|~<>]/.test(rest)) {
      buffer += rest[1];
      i += 2;
      continue;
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
// 표
// ---------------------------------------------------------------------------

/** 한 줄을 셀로 나눈다. 앞뒤 `|`는 버리고, `\\|`는 셀 안의 글자 `|`로 둔다. */
function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

/** `|---|:--:|---:|` 같은 구분 줄이면 열 정렬을, 아니면 null을 돌려준다. */
function parseSeparator(line: string): TableAlign[] | null {
  if (!line.includes("|") || !line.includes("-")) return null;
  const cells = splitRow(line);
  const align: TableAlign[] = [];
  for (const c of cells) {
    if (!/^:?-+:?$/.test(c)) return null;
    align.push(c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null);
  }
  return align;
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

    // 표: 머리글 줄 다음 줄이 구분 줄이면 시작한다. 구분 줄이 아직 오지 않은 스트리밍 중에는 문단으로 둔다.
    if (line.includes("|") && i + 1 < lines.length) {
      const align = parseSeparator(lines[i + 1]);
      if (align) {
        const header = splitRow(line);
        if (header.length === align.length) {
          flushParagraph();
          const rows: InlineNode[][][] = [];
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== "" && lines[j].includes("|")) {
            const cells = splitRow(lines[j]);
            // 열 수를 머리글에 맞춘다(모자라면 빈 칸, 넘치면 버림).
            rows.push(align.map((_, c) => parseInline(cells[c] ?? "", ids)));
            j++;
          }
          blocks.push({ type: "table", header: header.map((h) => parseInline(h, ids)), align, rows });
          i = j - 1;
          continue;
        }
      }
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
