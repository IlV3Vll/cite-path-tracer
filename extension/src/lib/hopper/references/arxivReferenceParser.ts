
import type { ReferenceItem } from "../../types";

export class ArxivReferenceParser {
  /**
   * arXiv HTML의 bibliography li 요소를 ParsedReference로 변환한다.
   */
  public static parse(liElement: HTMLElement): ReferenceItem {
    const rawText = this.getText(liElement);
    const externalLink = this.extractExternalUrl(liElement);

    return {
      id: liElement.getAttribute("id") ?? "",
      authors: this.extractAuthors(liElement) ?? [],
      title: this.extractTitle(liElement),
      publication: this.extractPublication(liElement),
      year: this.extractYear(liElement),
      label: this.getText(
        liElement.querySelector(".ltx_tag_bibitem, .ltx_tag")
      ),
      rawText,
      externalLink,
      linkSource: externalLink ? "html" : undefined,
      doi: this.extractDoi(externalLink, rawText),
      arxivId: this.extractArxivId(externalLink, rawText),
    };
  }

  /**
   * 링크 또는 본문 텍스트에서 DOI를 추출한다. (소문자로 정규화)
   */
  private static extractDoi(
    link: string | null,
    rawText: string
  ): string | undefined {
    const match = `${link ?? ""} ${rawText}`.match(
      /\b(10\.\d{4,9}\/[^\s"<>]+)/i
    );

    return match
      ? match[1].replace(/[.,;)\]]+$/, "").toLowerCase()
      : undefined;
  }

  /**
   * 링크 또는 본문 텍스트에서 arXiv ID(신형식 YYMM.NNNNN)를 추출한다.
   */
  private static extractArxivId(
    link: string | null,
    rawText: string
  ): string | undefined {
    const fromLink = link?.match(
      /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})(?:v\d+)?/i
    );

    if (fromLink) {
      return fromLink[1];
    }

    const fromText = rawText.match(
      /arXiv[:\s]+(\d{4}\.\d{4,5})(?:v\d+)?/i
    );

    return fromText?.[1];
  }

  /**
   * 참고문헌의 저자를 추출한다.
   *
   * 1. .ltx_creator .ltx_personname
   * 2. .ltx_creator
   * 3. 첫 번째 .ltx_bibblock (fallback)
   */
  private static extractAuthors(el: HTMLElement): string[] | null {
    const personNodes = el.querySelectorAll<HTMLElement>(
      ".ltx_creator .ltx_personname"
    );

    if (personNodes.length > 0) {
      return this.getTexts(personNodes);
    }

    const creatorNodes = el.querySelectorAll<HTMLElement>(
      ".ltx_creator"
    );

    if (creatorNodes.length > 0) {
      return this.getTexts(creatorNodes);
    }

    const blocks = this.getBibBlocks(el);

    if (blocks.length > 0) {
      return [blocks[0].replace(/[.,]\s*$/, "").trim()];
    }

    return null;
  }

  /**
   * 참고문헌 제목을 추출한다.
   *
   * 의미론적 태그를 우선하고,
   * 실패하면 두 번째 bibliography block을 사용한다.
   */
  private static extractTitle(el: HTMLElement): string | null {
    const semanticTitle = el.querySelector<HTMLElement>(
      ".ltx_title"
    );

    if (semanticTitle) {
      return this.getText(semanticTitle) || null;
    }

    const blocks = this.getBibBlocks(el);

    if (blocks.length >= 2) {
      const title = blocks[1].replace(/[.]\s*$/, "").trim();
      return title || null;
    }

    return null;
  }

  /**
   * 출판 정보 추출.
   * arXiv HTML에서 출판 정보가 italic으로 표시되는 패턴을 우선 탐색한다.
   */
  private static extractPublication(el: HTMLElement): string | null {
    const candidates = el.querySelectorAll<HTMLElement>(
      ".ltx_bibblock .ltx_font_italic, " +
      ".ltx_bibblock em, " +
      ".ltx_font_italic, em, i"
    );

    for (const candidate of candidates) {
      if (
        candidate.closest(".ltx_title") ||
        candidate.closest("cite")
      ) {
        continue;
      }

      const text = this.getText(candidate);

      if (text) {
        return text;
      }
    }

    return null;
  }

  /**
   * 발행 연도 추출.
   *
   * 1. 날짜 관련 태그
   * 2. 마지막 bibliography block의 끝부분
   */
  private static extractYear(el: HTMLElement): string | null {
    const dateEl = el.querySelector<HTMLElement>(
      ".ltx_date, time, .ltx_year"
    );

    if (dateEl) {
      const dateText = this.getText(dateEl);
      const yearMatch = dateText.match(/\b(?:19|20)\d{2}\b/);

      if (yearMatch) {
        return yearMatch[0];
      }
    }

    const blocks = this.getBibBlocks(el);

    if (blocks.length > 0) {
      const lastBlock = blocks[blocks.length - 1];
      const yearMatch = lastBlock.match(
        /(?:,|\s)\s*((?:19|20)\d{2})\.?\s*$/
      );

      if (yearMatch) {
        return yearMatch[1];
      }
    }

    // 마지막 block이 아닌 전체 텍스트에서도 시도
    const fullText = this.getText(el);
    const yearMatch = fullText.match(
      /\b((?:19|20)\d{2})\b(?=[.,]?\s*$)/
    );

    return yearMatch?.[1] ?? null;
  }

  /**
   * DOI > arXiv > 일반 외부 링크 순으로 URL을 선택한다.
   */
  private static extractExternalUrl(el: HTMLElement): string | null {
    const doiLink = el.querySelector<HTMLAnchorElement>(
      'a[href*="doi.org"], a.ltx_bib_doi'
    );

    if (doiLink?.href) {
      return doiLink.href;
    }

    const arxivLink = el.querySelector<HTMLAnchorElement>(
      'a[href*="arxiv.org"]'
    );

    if (arxivLink?.href) {
      return arxivLink.href;
    }

    const genericLink = el.querySelector<HTMLAnchorElement>(
      'a[href^="http"]'
    );

    return genericLink?.href ?? null;
  }

  /**
   * bibliography block의 직접 자식 텍스트를 추출한다.
   */
  private static getBibBlocks(el: HTMLElement): string[] {
    return Array.from(
      el.querySelectorAll<HTMLElement>(
        ":scope > .ltx_bibblock"
      )
    )
      .map(block => this.getText(block))
      .filter(Boolean);
  }

  /**
   * NodeList의 텍스트를 정규화하여 배열로 반환한다.
   */
  private static getTexts(
    nodes: NodeListOf<HTMLElement>
  ): string[] {
    return Array.from(nodes)
      .map(node => this.getText(node))
      .filter(Boolean);
  }

  /**
   * 공백 및 줄바꿈을 정규화한다.
   */
  private static getText(
    el: HTMLElement | null
  ): string {
    return (el?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
  }
}
