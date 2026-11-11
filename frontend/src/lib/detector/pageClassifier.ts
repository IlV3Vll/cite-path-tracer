import { canonicalArxivId } from '../ids/arxivId';

export type TabPageType =
  | 'ACADEMIC_ARXIV_HTML'
  | 'ARXIV_ABSTRACT_OR_PDF'
  | 'GENERAL_WEB'
  | 'UNSUPPORTED_SCHEME';

export interface TabClassificationResult {
  supported: boolean;
  type: TabPageType;
  tabId?: number;
  paperId?: string;
  url?: string;
  title?: string;
  authors?: string[];
  publishedDate?: string;
  abstract?: string;
}

export interface ArxivDomMetadata {
  title: string;
  authors: string[];
  abstract: string;
  publishedDate: string;
}

/**
 * 현재 활성화된 탭의 유형을 분류하고 메타데이터를 추출합니다.
 */
export async function classifyCurrentTab(): Promise<TabClassificationResult> {
  // 1. 크롬 환경이 아닌 경우(일반 브라우저 테스트 등) 방어 코드
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return {
      supported: false,
      type: 'GENERAL_WEB',
      url: typeof window !== 'undefined' ? window.location.href : undefined,
    };
  }

  try {
    // 2. 현재 창에서 활성화된 탭 조회
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // tab.id가 유효한 숫자인지 함께 검증
    if (!tab || !tab.url || typeof tab.id !== 'number') {
      return { supported: false, type: 'GENERAL_WEB' };
    }

    const { url, id: tabId } = tab;

    // chrome://, edge://, about:blank 등 특수 스킴 제외
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      return { supported: false, type: 'UNSUPPORTED_SCHEME', tabId, url };
    }

    // 3. arXiv HTML URL 패턴 검사: https://arxiv.org/html/{paperId}
    const arxivHtmlRegex = /^https?:\/\/arxiv\.org\/html\/([0-9]+\.[0-9]+(?:v[0-9]+)?)(?:[/?#]|$)/i;
    const match = url.match(arxivHtmlRegex);

    if (match) {
      // 버전 접미사(v1, v2)를 제거한 정규 ID. 캐시 키와 참고문헌 arxivId의 형식과 일치시킨다 (KI-3).
      const paperId = canonicalArxivId(match[1]);

      // 4. 해당 탭의 DOM 내부에서 정확한 메타데이터 추출 (tabId가 number임이 보장됨)
      const meta = await extractArxivDomMetadata(tabId);

      return {
        supported: true,
        type: 'ACADEMIC_ARXIV_HTML',
        tabId,
        paperId,
        url,
        title: meta?.title || tab.title || '',
        authors: meta?.authors || [],
        publishedDate: meta?.publishedDate || '',
        abstract: meta?.abstract || '',
      };
    }

    // 5. arXiv이지만 HTML이 아닌 경우 (초록 페이지 /abs/ 또는 PDF 뷰어) 안내용 분류
    if (url.includes('arxiv.org/abs/') || url.includes('arxiv.org/pdf/')) {
      const fallbackIdMatch = url.match(/(?:abs|pdf)\/([0-9]+\.[0-9]+)/);
      return {
        supported: false,
        type: 'ARXIV_ABSTRACT_OR_PDF',
        tabId,
        paperId: fallbackIdMatch ? fallbackIdMatch[1] : undefined,
        url,
      };
    }

    // 6. 그 외 일반 웹페이지
    return {
      supported: false,
      type: 'GENERAL_WEB',
      tabId,
      url,
    };
  } catch (error) {
    console.error('[pageClassifier] 감지 중 오류 발생:', error);
    return {
      supported: false,
      type: 'GENERAL_WEB',
    };
  }
}

/**
 * 탭 내부 DOM 컨텍스트에서 arXiv 논문 메타데이터를 추출하는 인젝션 함수
 * ⚠️ 주의: chrome.scripting.executeScript({ func }) 주입 함수이므로 외부 변수/타입 참조 없이 자체 완결
 */
async function extractArxivDomMetadata(tabId: number): Promise<ArxivDomMetadata | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const getText = (selector: string): string => {
          const el = document.querySelector(selector);
          return el?.textContent?.trim() || el?.getAttribute('content')?.trim() || '';
        };

        // 제목
        const title = getText('h1.ltx_title') || getText('meta[name="citation_title"]');

        // 저자 목록 (DOM 노드리스트가 비어있을 경우 meta 태그 fallback)
        let authorEls: NodeListOf<Element> = document.querySelectorAll('.ltx_personname');
        if (authorEls.length === 0) {
          authorEls = document.querySelectorAll('meta[name="citation_author"]');
        }

        const authors = Array.from(authorEls)
          .map((el) => el.textContent?.trim() || el.getAttribute('content')?.trim() || '')
          .filter(Boolean);

        // 초록(Abstract)
        const abstract = getText('.ltx_abstract p') || getText('meta[name="citation_abstract"]');

        // 공개일/게시일
        const dateEl = document.querySelector('meta[name="citation_date"]');
        const publishedDate = dateEl?.getAttribute('content') || '';

        return { title, authors, abstract, publishedDate };
      },
    });

    return (results?.[0]?.result as ArxivDomMetadata | undefined) || null;
  } catch (err) {
    console.warn('[pageClassifier] DOM 메타데이터 스크립트 주입 실패:', err);
    return null;
  }
}