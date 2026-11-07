// frontend/src/lib/hopper/contextHopper.js
import { parseArxivDom } from './arxivParser';

/**
 * 현재 활성화된 탭에서 논문 맥락 데이터를 수집하여 반환합니다.
 * @param {number} tabId
 */
export async function harvestArxivContext(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: parseArxivDom,
    });

    const parsedData = results?.[0]?.result;
    if (!parsedData) {
      throw new Error('DOM 파싱 결과가 비어 있습니다.');
    }

    // 로컬 스토리지 캐싱 (Reading Trail 축적용)
    const storageKey = `trail_${parsedData.paperId}`;
    await chrome.storage.local.set({ [storageKey]: parsedData });

    return parsedData;
  } catch (error) {
    console.error('[contextHopper] 파싱 실행 실패:', error);
    throw error;
  }
}