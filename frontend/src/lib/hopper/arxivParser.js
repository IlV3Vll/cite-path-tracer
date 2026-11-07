/**
 * arXiv HTML 문서의 DOM을 분석하여 구조화된 청크 및 인용 맥락을 추출합니다.
 * 이 함수는 탭 내부(DOM Context)에 주입되어 실행됩니다.
 *
 * ⚠️ 중요: chrome.scripting.executeScript({ func })는 이 함수의 "소스 문자열"만 페이지로 전달합니다.
 *    모듈 스코프에 있는 다른 함수/상수/import는 페이지에서 보이지 않으므로(ReferenceError),
 *    이 파일의 모든 헬퍼와 상수는 반드시 이 함수 "안"에 정의해야 합니다.
 *
 * @returns {{
 *   paperId: string,
 *   title: string,
 *   sections: Array<{ sectionId: string, heading: string, level: number, paragraphs: string[] }>,
 *   citations: Array<{
 *     citationKey: string,
 *     anchorText: string,
 *     contextSentence: string,
 *     sectionHeading: string,
 *     targetRef: { title: string, authors: string, label: string, rawText: string, externalLink: string } | null
 *   }>,
 *   references: Record<string, { title: string, authors: string, label: string, rawText: string, externalLink: string }>,
 *   diagnostics: {
 *     bibItems: number,
 *     citationLinks: number,
 *     unmatchedCitations: number,
 *     errors: string[]
 *   }
 * }}
 */
export function parseArxivDom() {
  // ------------------------------------------------------------------
  // 상수 / 헬퍼 (주입 시 함께 전달되도록 반드시 함수 내부에 정의)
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

  /** 문장 경계로 보지 않을 약어 (마침표 앞 단어, 소문자) */
  const ABBREVIATIONS = new Set([
    'al', 'i.e', 'e.g', 'fig', 'figs', 'eq', 'eqs', 'sec', 'secs', 'tab', 'vs', 'cf',
    'no', 'ref', 'refs', 'approx', 'resp', 'dr', 'mr', 'ms', 'prof', 'vol', 'pp', 'ch', 'ed', 'eds',
  ]);

  /** @type {string[]} */
  const errors = [];
  /** @param {string} stage @param {unknown} err */
  const recordError = (stage, err) => {
    if (errors.length < 10) errors.push(`${stage}: ${err instanceof Error ? err.message : String(err)}`);
  };

  /** @param {string} s */
  const collapse = (s) => s.replace(/\s+/g, ' ');

  /**
   * Element 또는 null/undefined에서 공백이 정리된 텍스트를 안전하게 추출
   * @param {Element | null | undefined} el
   * @returns {string}
   */
  const getText = (el) => collapse(el?.textContent || '').trim();

  /**
   * 섹션 노드의 제목 요소 (직속 우선, 없으면 내부 탐색)
   * @param {Element} secNode
   */
  const findHeadingEl = (secNode) =>
    secNode.querySelector(TITLE_SELECTOR) || secNode.querySelector('.ltx_title, h2, h3, h4');

  /**
   * 텍스트를 문장 구간 [start, end) 배열로 분리 (원문 오프셋 유지)
   * - 약어(et al., e.g., Fig. 등)와 소수점(0.5)은 문장 경계로 취급하지 않음
   * @param {string} text
   * @returns {Array<[number, number]>}
   */
  const splitSentences = (text) => {
    /** @type {Array<[number, number]>} */
    const spans = [];
    const boundary = /[.!?]+["'”’)\]]*\s+/g;
    let start = 0;
    let m;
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

  /**
   * 블록 안에서 "이 링크가 실제로 위치한" 문장을 오프셋 기반으로 추출
   * (앵커 텍스트가 '2020' 같은 연도뿐이므로 텍스트 includes 매칭은 엉뚱한 문장을 고르게 됨)
   * @param {Element} block
   * @param {Element} link
   */
  const getContextSentence = (block, link) => {
    const full = collapse(block.textContent || '');
    if (!full.trim()) return '';

    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(link, 0);
    const offset = collapse(range.toString()).length;

    const spans = splitSentences(full);
    const hit =
      spans.find(([s, e]) => offset >= s && offset <= e) ||
      [...spans].reverse().find(([s]) => s <= offset);

    return (hit ? full.slice(hit[0], hit[1]) : full).trim();
  };

  const paperId = window.location.pathname.replace(/^\/html\//, '').replace(/\/$/, '');
  const title = getText(document.querySelector('h1.ltx_title')) || document.title;

  // ==========================================
  // 1. 참고문헌(References / Bibliography) 수집
  // ==========================================
  /** @type {Record<string, { title: string, authors: string, label: string, rawText: string, externalLink: string }>} */
  const references = {};
  const bibItems = document.querySelectorAll(
    '.ltx_bibliography .ltx_bibitem, .ltx_bibliography li, section.ltx_bibliography ul > li, .ltx_biblist li'
  );

  bibItems.forEach((item) => {
    try {
      const bibId = item.id || item.querySelector('[id]')?.id || '';
      if (!bibId) return;

      const extLinkEl = item.querySelector('a.ltx_ref_external, a[href^="http"], a[href^="https"]');

      const refData = {
        title: getText(item.querySelector('.ltx_title, .ltx_bib_title')),
        authors: getText(item.querySelector('.ltx_authors, .ltx_bib_authors')),
        // "Brown et al. (2020)" 또는 "[1]" 같은 본문 표기 라벨
        label: getText(item.querySelector('.ltx_tag_bibitem, .ltx_tag')),
        rawText: getText(item),
        externalLink: extLinkEl?.getAttribute('href') || '',
      };

      // "bib.bib1"과 "bib1" 접두사 차이를 모두 허용하도록 2중 매핑
      references[bibId] = refData;
      references[bibId.replace(/^bib\./, '')] = refData;
    } catch (err) {
      recordError('reference', err);
    }
  });

  // ==========================================
  // 2. 섹션 구조 인지 청킹 (RQ1 대응)
  // ==========================================
  /** @type {Array<{ sectionId: string, heading: string, level: number, paragraphs: string[] }>} */
  const sections = [];

  document.querySelectorAll(SECTION_SELECTOR).forEach((secNode) => {
    try {
      const heading =
        getText(findHeadingEl(secNode)) ||
        (secNode.classList.contains('ltx_abstract') ? 'Abstract' : 'Untitled Section');

      let level = 2;
      if (secNode.classList.contains('ltx_subsection')) level = 3;
      if (secNode.classList.contains('ltx_subsubsection')) level = 4;
      if (secNode.classList.contains('ltx_paragraph')) level = 5;

      // 해당 섹션 직속 문단만 수집 (하위 중첩 섹션 문단 제외)
      /** @type {string[]} */
      const paragraphs = [];
      secNode.querySelectorAll('p.ltx_p').forEach((p) => {
        if (p.closest(SECTION_SELECTOR) === secNode) {
          const text = getText(p);
          if (text) paragraphs.push(text);
        }
      });

      if (paragraphs.length > 0) {
        sections.push({ sectionId: secNode.id || `sec-${sections.length + 1}`, heading, level, paragraphs });
      }
    } catch (err) {
      recordError('section', err);
    }
  });

  // ==========================================
  // 3. 본문 내 인용 링크 및 인용 문맥 문장 추출 (RQ2 대응)
  // ==========================================
  /** @type {Array<{ citationKey: string, anchorText: string, contextSentence: string, sectionHeading: string, targetRef: any }>} */
  const citations = [];
  let citationLinks = 0;
  let unmatchedCitations = 0;

  // '#bib' 같은 ID 규칙을 가정하지 않고, 문서 내 모든 해시 링크를 후보로 두고
  // "참고문헌에 실제 존재하는 ID를 가리키는가"로 인용 여부를 판정합니다.
  document.querySelectorAll('a[href*="#"]').forEach((link) => {
    try {
      // 하단 참고문헌 목록 영역 내부의 링크는 제외
      if (link.closest(BIB_SELECTOR)) return;

      const rawHref = link.getAttribute('href') || '';
      const hashIndex = rawHref.indexOf('#');
      if (hashIndex === -1) return;

      // 다른 사이트로 향하는 링크 제외 (해시 전용 / 상대경로 / 동일 origin만 허용)
      if (hashIndex > 0 && /** @type {HTMLAnchorElement} */ (link).origin !== window.location.origin) return;

      let targetId = rawHref.slice(hashIndex + 1).split(/[?&]/)[0].trim();
      try { targetId = decodeURIComponent(targetId); } catch (_e) { /* 그대로 사용 */ }
      if (!targetId) return;

      const targetRef = references[targetId] || references[targetId.replace(/^bib\./, '')] || null;
      const inCite = !!link.closest('cite');

      // 참고문헌에 존재하는 ID이거나, <cite> 안에서 bib/cite 계열 ID를 가리키는 경우만 인용으로 인정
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