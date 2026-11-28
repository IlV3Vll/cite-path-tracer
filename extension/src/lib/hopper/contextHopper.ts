import type { ArxivParseResult } from './arxiv/arxivParser';

/** 탭 안에서 파서를 실행한 결과. 함수 안에서 예외를 던지면 호출한 쪽은 원인 없이 빈 결과만 받으므로, 상태를 값으로 돌려준다. */
type ProbeResult = { status: 'ok'; data: ArxivParseResult | null } | { status: 'missing' };

/** `chrome.scripting`에서 쓰는 부분. 테스트에서 가짜로 바꿀 수 있게 따로 둔다. */
export interface ScriptingApi {
  executeScript(injection: {
    target: { tabId: number };
    world?: 'ISOLATED' | 'MAIN';
    func?: () => unknown;
    files?: string[];
  }): Promise<Array<{ result?: unknown }> | undefined>;
}

export interface HarvestOptions {
  /** 파서를 탭에 직접 넣을 때 쓸 스크립트 파일(확장 루트 기준 경로). 없으면 넣기를 시도하지 않는다. */
  extractorFiles?: string[];
  /** 파일을 넣은 뒤 파서가 등록되기를 기다리는 횟수와 간격(개발 서버의 로더는 비동기로 등록한다). */
  retries?: number;
  retryDelayMs?: number;
}

const MISSING_HINT =
  '이 탭에 논문 파서를 넣지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.';

/** 탭에서 파서를 찾아 실행한다. 파서가 없으면 { status: 'missing' }. */
function probeExtractor(): ProbeResult {
  const extractor = (
    globalThis as typeof globalThis & {
      __citationTrailArxivExtractor?: () => unknown;
    }
  ).__citationTrailArxivExtractor;
  if (typeof extractor !== 'function') return { status: 'missing' };
  return { status: 'ok', data: (extractor() as ArxivParseResult | undefined) ?? null };
}

async function runProbe(scripting: ScriptingApi, tabId: number): Promise<ProbeResult | null> {
  const results = await scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: probeExtractor });
  return (results?.[0]?.result as ProbeResult | undefined) ?? null;
}

/** manifest의 content script 목록에서 arXiv 파서 스크립트 파일을 찾는다. */
export function extractorFilesFromManifest(
  manifest: { content_scripts?: Array<{ js?: string[] }> } | undefined
): string[] {
  const files = (manifest?.content_scripts ?? []).flatMap((cs) => cs.js ?? []);
  return files.filter((file) => /arxivDocumentExtractor/i.test(file));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 탭의 논문 DOM을 파싱한다. 확장을 새로 빌드·로드하기 전에 열려 있던 탭에는 content script가 들어 있지 않아 파서가 없다.
 * 그때는 새로고침을 요구하지 않고 파서 스크립트를 탭에 직접 넣은 뒤 다시 실행한다.
 */
export async function harvestWithScripting(
  scripting: ScriptingApi,
  tabId: number,
  options: HarvestOptions = {}
): Promise<ArxivParseResult> {
  const { extractorFiles = [], retries = 10, retryDelayMs = 100 } = options;

  let probe = await runProbe(scripting, tabId);
  if (!probe) throw new Error('탭에서 스크립트를 실행하지 못했습니다. 페이지 접근 권한을 확인해 주세요.');

  if (probe.status === 'missing') {
    if (extractorFiles.length === 0) throw new Error(MISSING_HINT);
    console.info('[contextHopper] 파서가 없는 탭입니다. 파서를 직접 넣고 다시 시도합니다.');
    await scripting.executeScript({ target: { tabId }, world: 'ISOLATED', files: extractorFiles });
    for (let attempt = 0; attempt <= retries; attempt++) {
      probe = (await runProbe(scripting, tabId)) ?? { status: 'missing' };
      if (probe.status === 'ok') break;
      if (attempt < retries) await sleep(retryDelayMs);
    }
    if (probe.status === 'missing') throw new Error(MISSING_HINT);
  }

  if (!probe.data) throw new Error('논문 본문을 파싱한 결과가 비어 있습니다. 페이지가 다 열린 뒤 다시 시도해 주세요.');
  return probe.data;
}

/**
 * 현재 활성화된 탭에서 논문 맥락 데이터를 수집하여 반환합니다.
 * 파싱 결과는 chrome.storage.local에 쓰지 않는다 (KI-2). 영속 저장은 IndexedDB 캐시(globalPaperCache)가 담당한다.
 * @param tabId 분석할 브라우저 탭 ID
 */
export async function harvestArxivContext(tabId: number): Promise<ArxivParseResult> {
  // 크롬 확장 프로그램 API 런타임 가드
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    throw new Error('Chrome Extension 환경(chrome.scripting API)이 아닙니다.');
  }

  try {
    return await harvestWithScripting(chrome.scripting as unknown as ScriptingApi, tabId, {
      extractorFiles: extractorFilesFromManifest(chrome.runtime?.getManifest?.()),
    });
  } catch (error) {
    console.error('[contextHopper] 파싱 실행 실패:', error);
    throw error;
  }
}
