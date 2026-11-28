import type { ReferenceItem } from "../../types";
import { canonicalArxivId } from "../../ids/arxivId";
import { ArxivReferenceParser } from "../references/arxivReferenceParser";

/**
 * RAG chunk의 원본 단위. 텍스트가 있는 `p.ltx_p` 한 개, 또는 표(`figure.ltx_table`) 한 개(캡션과 행을 이어 붙인 텍스트).
 * 표 chunk는 섹션의 문단 chunk 뒤에 붙는다.
 */
export interface ParagraphItem {
  /** 문단은 `${sectionId}_p${섹션 내 순번}`, 표는 `${sectionId}_t${섹션 내 표 순번}`. CitationItem.chunkId가 같은 값을 가리킨다 */
  chunkId: string;
  text: string;
  /** 이 문단이 인용한 참고문헌 키 (ArxivParseResult.references의 키). 등장 순서, 중복 없음 */
  referenceIds: string[];
}

export interface PaperSection {
  sectionId: string;
  heading: string;
  level: number;
  paragraphs: ParagraphItem[];
}

export interface CitationItem {
  /** 링크의 원본 앵커 ID (예: "bib.bib3"). references의 키와 접두사가 다를 수 있으므로 매칭에는 refKey를 쓴다 */
  citationKey: string;
  /** references의 키. 참고문헌과 매칭되지 않으면 null */
  refKey: string | null;
  anchorText: string;
  contextSentence: string;
  /** 인용이 속한 섹션 요소의 ID. 섹션 안이 아니면 null */
  sectionId: string | null;
  sectionHeading: string;
  /** 인용이 속한 chunk(`p.ltx_p` 문단 또는 `figure.ltx_table` 표). 목록·그림 캡션 등 chunk가 아닌 블록이면 null */
  chunkId: string | null;
  targetRef: ReferenceItem | null;
}

export interface ArxivParseResult {
  paperId: string;
  title: string;
  sections: PaperSection[];
  citations: CitationItem[];
  references: Record<string, ReferenceItem>;
  diagnostics: {
    bibItems: number;
    citationLinks: number;
    unmatchedCitations: number;
    /** 표(`_t`) chunk 수. 이 필드가 없으면 표 chunk를 만들지 않는 예전 파서가 돈 것이다 */
    tableChunks: number;
    errors: string[];
  };
}


export class ArxivDocumentExtractor {
/**
 * arXiv HTML 문서의 DOM을 분석하여 구조화된 청크 및 인용 맥락을 추출합니다.
 * ⚠️ 주의: chrome.scripting.executeScript({ func })로 주입되므로 외부 스코프 참조 금지
 */
  public static extract(): ArxivParseResult {
    // ------------------------------------------------------------------
    // 상수 / 헬퍼 (주입 시 격리 보장을 위해 함수 내부 유지)
    // ------------------------------------------------------------------
    const SECTION_SELECTOR = [
      'section.ltx_section',
      'section.ltx_subsection',
      'section.ltx_subsubsection',
      'section.ltx_appendix',
      'section.ltx_paragraph',
      '.ltx_abstract',
    ].join(', ');
    
    const TITLE_SELECTOR = ':scope > .ltx_title, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6';
    const BIB_SELECTOR = '.ltx_bibliography, section.ltx_bibliography, ul.ltx_biblist';
    const BLOCK_SELECTOR = 'p.ltx_p, p, li, tr, td, figcaption, div.ltx_para';
    // 수식 표(table.ltx_equation 등)는 포함하지 않는다. 데이터 표는 figure.ltx_table 안에 있다.
    const TABLE_SELECTOR = 'figure.ltx_table';
    /** 표 chunk 텍스트 길이 상한. 임베딩 입력 한도를 크게 넘는 거대한 표가 한 chunk를 차지하지 않게 한다 */
    const MAX_TABLE_CHARS = 2000;

    const ABBREVIATIONS = new Set([
      'al', 'i.e', 'e.g', 'fig', 'figs', 'eq', 'eqs', 'sec', 'secs', 'tab', 'vs', 'cf',
      'no', 'ref', 'refs', 'approx', 'resp', 'dr', 'mr', 'ms', 'prof', 'vol', 'pp', 'ch', 'ed', 'eds',
    ]);

    const errors: string[] = [];
    const recordError = (stage: string, err: unknown) => {
      if (errors.length < 10) {
        errors.push(`${stage}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    const collapse = (s: string) => s.replace(/\s+/g, ' ');

    /**
     * 수식(`<math>`)을 alttext(LaTeX) 한 번만 남기도록 `root` 안(복제본)에서 바꾼다.
     * arXiv HTML의 `<math alttext="x"><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>`는
     * `textContent`가 렌더링 글자와 LaTeX 주석을 모두 이어 붙여 "xx"가 된다(KI-14). alttext가 없으면 LaTeX 주석, 그것도 없으면
     * 렌더링 글자(`semantics`의 첫 자식)를 쓴다.
     */
    const replaceMathWithText = (root: Element) => {
      root.querySelectorAll('math').forEach((m) => {
        const alt =
          m.getAttribute('alttext') ??
          m.querySelector('annotation[encoding="application/x-tex"]')?.textContent ??
          m.querySelector('semantics')?.firstElementChild?.textContent ??
          m.textContent ??
          '';
        m.replaceWith(document.createTextNode(alt));
      });
    };
    /** 수식을 한 번만 센 텍스트(공백 정리 전). 수식이 없으면 복제하지 않는다 */
    const plainText = (el: Element): string => {
      if (!el.querySelector('math')) return el.textContent || '';
      const clone = el.cloneNode(true) as Element;
      replaceMathWithText(clone);
      return clone.textContent || '';
    };
    const getText = (el: Element | null | undefined): string => (el ? collapse(plainText(el)).trim() : '');

    const findHeadingEl = (secNode: Element) =>
      secNode.querySelector(TITLE_SELECTOR) || secNode.querySelector('.ltx_title, h2, h3, h4');

    const splitSentences = (text: string): Array<[number, number]> => {
      const spans: Array<[number, number]> = [];
      const boundary = /[.!?]+["'”’)\]]*\s+/g;
      let start = 0;
      let m: RegExpExecArray | null;

      while ((m = boundary.exec(text)) !== null) {
        const afterBoundary = m.index + m[0].length;
        const lastWord = (text.slice(start, m.index).match(/(\S+)$/)?.[1] || '')
          .toLowerCase()
          .replace(/^[("'“‘[]+/, '');
        const next = text.charAt(afterBoundary);
        const nextIsLowercaseLetter = next !== '' && next === next.toLowerCase() && next !== next.toUpperCase();

        if (ABBREVIATIONS.has(lastWord) || nextIsLowercaseLetter) continue;

        spans.push([start, m.index + m[0].trimEnd().length]);
        start = afterBoundary;
      }
      if (start < text.length) spans.push([start, text.length]);
      return spans;
    };

    const getContextSentence = (block: Element, link: Element): string => {
      const full = collapse(plainText(block));
      if (!full.trim()) return '';

      try {
        // 링크 앞까지의 글자 수를 수식을 한 번만 센 텍스트에서 구한다. 살아 있는 DOM의 Range는 수식을 두 번 세므로
        // 복제본에서 링크 위치에 표지를 넣고 수식을 바꾼 뒤 표지 앞 글자 수를 잰다.
        const marker = '\u0001';
        const blockClone = block.cloneNode(true) as Element;
        const links = Array.from(block.querySelectorAll('a'));
        const linkClone = blockClone.querySelectorAll('a')[links.indexOf(link as HTMLAnchorElement)];
        let offset: number;
        if (linkClone && linkClone.parentNode) {
          linkClone.parentNode.insertBefore(document.createTextNode(marker), linkClone);
          replaceMathWithText(blockClone);
          const marked = collapse(blockClone.textContent || '');
          offset = Math.max(0, marked.indexOf(marker));
        } else {
          const range = document.createRange();
          range.selectNodeContents(block);
          range.setEnd(link, 0);
          offset = collapse(range.toString()).length;
        }

        const spans = splitSentences(full);
        const hit =
          spans.find(([s, e]) => offset >= s && offset <= e) ||
          [...spans].reverse().find(([s]) => s <= offset);

        return (hit ? full.slice(hit[0], hit[1]) : full).trim();
      } catch {
        return full.trim();
      }
    };

    // 버전 접미사(v1, v2)를 제거한 정규 ID. pageClassifier / 참고문헌의 arxivId와 같은 형식이어야 한다.
    const paperId = canonicalArxivId(window.location.pathname.replace(/^\/html\//, ''));
    const title = getText(document.querySelector('h1.ltx_title')) || document.title;

    // ==========================================
    // 1. 참고문헌(References / Bibliography) 수집
    // ==========================================
    const bibItems = document.querySelectorAll<HTMLElement>(
      "li.ltx_bibitem"
    );

    console.log("[parseArxivDom] started");
  console.log("[parseArxivDom] bibItems:", bibItems.length);

    const references: Record<string, ReferenceItem> = {};

    for (const item of bibItems) {
      const reference = ArxivReferenceParser.parse(item);

      if (reference.id) {
        const normalizedId = reference.id.replace(/^bib\./, "");
        references[normalizedId] = reference;
      }
    }

    // ------------------------------------------------------------------
    // 인용 링크 해석 (문단별 referenceIds와 본문 인용 추출이 같은 규칙을 쓰도록 공유)
    // ------------------------------------------------------------------
    interface ResolvedCitationLink {
      targetId: string;
      refKey: string | null;
      targetRef: ReferenceItem | null;
    }

    const resolveCitationLink = (link: Element): ResolvedCitationLink | null => {
      if (link.closest(BIB_SELECTOR)) return null;

      const rawHref = link.getAttribute('href') || '';
      const hashIndex = rawHref.indexOf('#');
      if (hashIndex === -1) return null;

      const anchor = link as HTMLAnchorElement;
      if (hashIndex > 0 && anchor.origin && anchor.origin !== window.location.origin) return null;

      let targetId = rawHref.slice(hashIndex + 1).split(/[?&]/)[0].trim();
      try {
        targetId = decodeURIComponent(targetId);
      } catch {
        /* decode 실패 시 raw string 유지 */
      }
      if (!targetId) return null;

      const strippedId = targetId.replace(/^bib\./, '');
      const refKey = targetId in references ? targetId : strippedId in references ? strippedId : null;
      const targetRef = refKey ? references[refKey] : null;
      const inCite = !!link.closest('cite');

      if (!targetRef && !(inCite && /^(bib|cite)/i.test(targetId))) return null;

      return { targetId, refKey, targetRef };
    };

    // ==========================================
    // 2. 섹션 구조 인지 청킹
    // ==========================================
    const sections: PaperSection[] = [];
    /** `p.ltx_p` 요소 → chunkId. 본문 인용을 chunk에 연결할 때 쓴다 */
    const chunkIdByParagraph = new Map<Element, string>();
    /** `figure.ltx_table` 요소 → chunkId */
    const chunkIdByTable = new Map<Element, string>();
    /** chunk가 있는 섹션 요소 → sectionId */
    const sectionIdByNode = new Map<Element, string>();

    document.querySelectorAll(SECTION_SELECTOR).forEach((secNode) => {
      try {
        const heading =
          getText(findHeadingEl(secNode)) ||
          (secNode.classList.contains('ltx_abstract') ? 'Abstract' : 'Untitled Section');

        let level = 2;
        if (secNode.classList.contains('ltx_subsection')) level = 3;
        if (secNode.classList.contains('ltx_subsubsection')) level = 4;
        if (secNode.classList.contains('ltx_paragraph')) level = 5;

        const sectionId = secNode.id || `sec-${sections.length + 1}`;
        const paragraphs: ParagraphItem[] = [];
        secNode.querySelectorAll('p.ltx_p').forEach((p) => {
          if (p.closest(SECTION_SELECTOR) === secNode) {
            const text = getText(p);
            if (!text) return;

            const referenceIds: string[] = [];
            p.querySelectorAll('a[href*="#"]').forEach((a) => {
              const resolved = resolveCitationLink(a);
              if (resolved?.refKey && !referenceIds.includes(resolved.refKey)) {
                referenceIds.push(resolved.refKey);
              }
            });

            const chunkId = `${sectionId}_p${paragraphs.length}`;
            chunkIdByParagraph.set(p, chunkId);
            paragraphs.push({ chunkId, text, referenceIds });
          }
        });

        // 표 chunk는 문단 chunk 뒤에 붙인다. 문단 순번(`_p`)이 표 때문에 밀리지 않아야 페이지 이동이 같은 규칙을 쓴다.
        let tableCount = 0;
        secNode.querySelectorAll(TABLE_SELECTOR).forEach((fig) => {
          if (fig.closest(SECTION_SELECTOR) !== secNode) return;

          const caption = getText(fig.querySelector('figcaption'));
          const rows: string[] = [];
          fig.querySelectorAll('tr').forEach((tr) => {
            const cells = Array.from(tr.querySelectorAll('td, th'))
              .map((cell) => getText(cell))
              .filter((cellText) => cellText !== '');
            if (cells.length > 0) rows.push(cells.join(' | '));
          });
          let text = [caption, ...rows].filter((part) => part !== '').join('\n');
          if (!text) return;
          if (text.length > MAX_TABLE_CHARS) text = `${text.slice(0, MAX_TABLE_CHARS).trimEnd()}…`;

          const referenceIds: string[] = [];
          fig.querySelectorAll('a[href*="#"]').forEach((a) => {
            const resolved = resolveCitationLink(a);
            if (resolved?.refKey && !referenceIds.includes(resolved.refKey)) {
              referenceIds.push(resolved.refKey);
            }
          });

          const chunkId = `${sectionId}_t${tableCount++}`;
          chunkIdByTable.set(fig, chunkId);
          paragraphs.push({ chunkId, text, referenceIds });
        });

        if (paragraphs.length > 0) {
          sectionIdByNode.set(secNode, sectionId);
          sections.push({ sectionId, heading, level, paragraphs });
        }
      } catch (err) {
        recordError('section', err);
      }
    });

    // ==========================================
    // 3. 본문 내 인용 링크 및 문맥 추출
    // ==========================================
    const citations: CitationItem[] = [];
    let citationLinks = 0;
    let unmatchedCitations = 0;

    document.querySelectorAll('a[href*="#"]').forEach((link) => {
      try {
        const resolved = resolveCitationLink(link);
        if (!resolved) return;

        const { targetId, refKey, targetRef } = resolved;

        citationLinks++;
        if (!targetRef) unmatchedCitations++;

        const anchorText = getText(link) || getText(link.closest('cite')) || '[Ref]';
        const parentBlock = link.closest(BLOCK_SELECTOR) || link.parentElement;
        const parentSection = link.closest(SECTION_SELECTOR);
        const sectionHeading = (parentSection && getText(findHeadingEl(parentSection))) || 'Body';
        const sectionId = parentSection
          ? sectionIdByNode.get(parentSection) || parentSection.id || null
          : null;

        const paragraph = link.closest('p.ltx_p');
        const table = link.closest(TABLE_SELECTOR);
        const chunkId =
          (paragraph && chunkIdByParagraph.get(paragraph)) || (table && chunkIdByTable.get(table)) || null;

        const contextSentence = parentBlock ? getContextSentence(parentBlock, link) : '';

        citations.push({
          citationKey: targetId,
          refKey,
          anchorText,
          contextSentence: contextSentence || anchorText,
          sectionId,
          sectionHeading,
          chunkId,
          targetRef,
        });
      } catch (err) {
        recordError('citation', err);
      }
    });

    return {
      paperId,
      title,
      sections,
      citations,
      references,
      diagnostics: {
        bibItems: bibItems.length,
        citationLinks,
        unmatchedCitations,
        tableChunks: sections.reduce((n, sec) => n + sec.paragraphs.filter((p) => /_t\d+$/.test(p.chunkId)).length, 0),
        errors,
      },
    };
  }
}