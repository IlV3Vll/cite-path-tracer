export interface ReferenceItem {
  title: string;
  authors: string;
  label: string;
  rawText: string;
  externalLink: string;
}

export interface PaperSection {
  sectionId: string;
  heading: string;
  level: number;
  paragraphs: string[];
}

export interface CitationItem {
  citationKey: string;
  anchorText: string;
  contextSentence: string;
  sectionHeading: string;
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
    errors: string[];
  };
}

/**
 * arXiv HTML 문서의 DOM을 분석하여 구조화된 청크 및 인용 맥락을 추출합니다.
 * ⚠️ 주의: chrome.scripting.executeScript({ func })로 주입되므로 외부 스코프 참조 금지
 */
export function parseArxivDom(): ArxivParseResult {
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
  const getText = (el: Element | null | undefined): string => collapse(el?.textContent || '').trim();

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
    const full = collapse(block.textContent || '');
    if (!full.trim()) return '';

    try {
      const range = document.createRange();
      range.selectNodeContents(block);
      range.setEnd(link, 0);
      const offset = collapse(range.toString()).length;

      const spans = splitSentences(full);
      const hit =
        spans.find(([s, e]) => offset >= s && offset <= e) ||
        [...spans].reverse().find(([s]) => s <= offset);

      return (hit ? full.slice(hit[0], hit[1]) : full).trim();
    } catch {
      return full.trim();
    }
  };

  const paperId = window.location.pathname.replace(/^\/html\//, '').replace(/\/$/, '');
  const title = getText(document.querySelector('h1.ltx_title')) || document.title;

  // ==========================================
  // 1. 참고문헌(References / Bibliography) 수집
  // ==========================================
  const references: Record<string, ReferenceItem> = {};
  const bibItems = document.querySelectorAll(
    '.ltx_bibliography .ltx_bibitem, .ltx_bibliography li, section.ltx_bibliography ul > li, .ltx_biblist li'
  );

  bibItems.forEach((item) => {
    try {
      const bibId = item.id || item.querySelector('[id]')?.id || '';
      if (!bibId) return;

      const extLinkEl = item.querySelector('a.ltx_ref_external, a[href^="http"], a[href^="https"]');

      const refData: ReferenceItem = {
        title: getText(item.querySelector('.ltx_title, .ltx_bib_title')),
        authors: getText(item.querySelector('.ltx_authors, .ltx_bib_authors')),
        label: getText(item.querySelector('.ltx_tag_bibitem, .ltx_tag')),
        rawText: getText(item),
        externalLink: extLinkEl?.getAttribute('href') || '',
      };

      references[bibId] = refData;
      references[bibId.replace(/^bib\./, '')] = refData;
    } catch (err) {
      recordError('reference', err);
    }
  });

  // ==========================================
  // 2. 섹션 구조 인지 청킹
  // ==========================================
  const sections: PaperSection[] = [];

  document.querySelectorAll(SECTION_SELECTOR).forEach((secNode) => {
    try {
      const heading =
        getText(findHeadingEl(secNode)) ||
        (secNode.classList.contains('ltx_abstract') ? 'Abstract' : 'Untitled Section');

      let level = 2;
      if (secNode.classList.contains('ltx_subsection')) level = 3;
      if (secNode.classList.contains('ltx_subsubsection')) level = 4;
      if (secNode.classList.contains('ltx_paragraph')) level = 5;

      const paragraphs: string[] = [];
      secNode.querySelectorAll('p.ltx_p').forEach((p) => {
        if (p.closest(SECTION_SELECTOR) === secNode) {
          const text = getText(p);
          if (text) paragraphs.push(text);
        }
      });

      if (paragraphs.length > 0) {
        sections.push({
          sectionId: secNode.id || `sec-${sections.length + 1}`,
          heading,
          level,
          paragraphs,
        });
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
      if (link.closest(BIB_SELECTOR)) return;

      const rawHref = link.getAttribute('href') || '';
      const hashIndex = rawHref.indexOf('#');
      if (hashIndex === -1) return;

      const anchor = link as HTMLAnchorElement;
      if (hashIndex > 0 && anchor.origin && anchor.origin !== window.location.origin) return;

      let targetId = rawHref.slice(hashIndex + 1).split(/[?&]/)[0].trim();
      try {
        targetId = decodeURIComponent(targetId);
      } catch {
        /* decode 실패 시 raw string 유지 */
      }
      if (!targetId) return;

      const targetRef = references[targetId] || references[targetId.replace(/^bib\./, '')] || null;
      const inCite = !!link.closest('cite');

      if (!targetRef && !(inCite && /^(bib|cite)/i.test(targetId))) return;

      citationLinks++;
      if (!targetRef) unmatchedCitations++;

      const anchorText = getText(link) || getText(link.closest('cite')) || '[Ref]';
      const parentBlock = link.closest(BLOCK_SELECTOR) || link.parentElement;
      const parentSection = link.closest(SECTION_SELECTOR);
      const sectionHeading = (parentSection && getText(findHeadingEl(parentSection))) || 'Body';

      const contextSentence = parentBlock ? getContextSentence(parentBlock, link) : '';

      citations.push({
        citationKey: targetId,
        anchorText,
        contextSentence: contextSentence || anchorText,
        sectionHeading,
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
      errors,
    },
  };
}