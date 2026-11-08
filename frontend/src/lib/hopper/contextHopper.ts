import { type ArxivParseResult } from './arxiv/arxivParser';

/**
 * 현재 활성화된 탭에서 논문 맥락 데이터를 수집하여 반환합니다.
 * @param tabId 분석할 브라우저 탭 ID
 */
export async function harvestArxivContext(tabId: number): Promise<ArxivParseResult> {
  // 1. 크롬 확장 프로그램 API 런타임 가드
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    throw new Error('Chrome Extension 환경(chrome.scripting API)이 아닙니다.');
  }

  try {
    // 2. 대상 탭에 parseArxivDom 주입 및 실행
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: () => {
        const extractor = (
          globalThis as typeof globalThis & {
            __citationTrailArxivExtractor?: () => unknown;
          }
        ).__citationTrailArxivExtractor;

        if (typeof extractor !== "function") {
          throw new Error(
            "ArxivDocumentExtractor가 등록되지 않았습니다. 페이지를 새로고침해 주세요."
          );
        }

        return extractor();
      },
    });

    const parsedData = results?.[0]?.result as ArxivParseResult | undefined;

    if (!parsedData) {
      throw new Error("DOM 파싱 결과가 비어 있습니다.");
    }

    // 3. 로컬 스토리지 캐싱 (Reading Trail 축적용)
    const storageKey = `trail_${parsedData.paperId}`;
    if (chrome.storage?.local) {
      await chrome.storage.local.set({ [storageKey]: parsedData });
    }

    return parsedData;
  } catch (error) {
    console.error('[contextHopper] 파싱 실행 실패:', error);
    throw error;
  }
}