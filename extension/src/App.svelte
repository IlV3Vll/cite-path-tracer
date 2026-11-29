<script>
  import { onMount } from 'svelte';
  import { classifyCurrentTab } from './lib/detector/pageClassifier.js';
  import { harvestArxivContext } from './lib/hopper/contextHopper.js';
  import ChatPanel from './lib/chat/components/ChatPanel.svelte';
  import {
    prepareReferenceLinks,
    runResolveJob,
  } from './lib/hopper/references/referenceLinkResolver.js';

  /**
   * @typedef {'INITIALIZING' | 'SUPPORTED' | 'ARXIV_PDF_OR_ABS' | 'UNSUPPORTED' | 'ERROR'} AppViewStatus
   */

  /** @type {AppViewStatus} */
  let viewStatus = $state('INITIALIZING');
  /** @type {string} */
  let currentPaperId = $state('');
  /** @type {any} */
  let citationData = $state(null);
  /** @type {string} */
  let currentUrl = $state('');
  /** @type {string} */
  let errorMessage = $state('');

  /**
   * @typedef {Object} ArxivParseResult
   * @property {string} paperId
   * @property {string} title
   * @property {Array<Object>} sections
   * @property {Array<Object>} citations
   * @property {Object} references
   * @property {{
   *   bibItems: number,
   *   citationLinks: number,
   *   unmatchedCitations: number,
   *   tableChunks: number,
   *   errors: string[]
   * }} diagnostics
   */

  /**
   * 탭 이벤트(onActivated/onUpdated)가 연달아 발생해도 "가장 마지막 호출"의 결과만 반영하기 위한 시퀀스.
   * 이전 호출이 늦게 끝나 최신 상태를 덮어쓰거나, 스피너 상태로 되돌리는 것을 막습니다.
   */
  let requestSeq = 0;

  /** @type {AbortController | null} */
  let linkAbort = null;

  /**
   * OpenAlex 링크 조회는 화면을 막지 않고 백그라운드로 진행합니다.
   * 결과가 올 때마다 해당 reference 항목만 갱신됩니다.
   *
   * @param {import('./lib/hopper/references/referenceLinkResolver.js').ResolveJob} job
   * @param {string} paperId
   */
  function startLinkResolution(job, paperId) {
    linkAbort?.abort();
    linkAbort = new AbortController();

    // 이 시점의 (reactive) 객체를 붙잡아 둔다. 이후 탭 전환으로 citationData가 교체돼도 새 논문을 건드리지 않는다.
    const data = citationData;

    runResolveJob(job, {
      paperId,
      signal: linkAbort.signal,
      onUpdate: (refKey, patch) => {
        const target = data?.references?.[refKey];
        if (target) Object.assign(target, patch);
      },
    }).catch((err) => console.warn('[App] 링크 조회 실패:', err));
  }

  /**
   * 활성화된 탭을 감지하고 상태에 따라 DOM 파싱을 트리거합니다.
   * 어떤 경로로 끝나더라도 반드시 INITIALIZING 이외의 상태로 전환됩니다.
   */
  async function initTabContext() {
    const seq = ++requestSeq;
    const isStale = () => seq !== requestSeq;

    // 이전 논문의 링크 조회가 남아 있으면 중단 (OpenAlex 크레딧 낭비 방지)
    linkAbort?.abort();

    viewStatus = 'INITIALIZING';
    errorMessage = '';

    try {
      const classification = await classifyCurrentTab();
      if (isStale()) return;

      currentUrl = classification.url || '';
      currentPaperId = classification.paperId || '';

      switch (classification.type) {
        case 'ACADEMIC_ARXIV_HTML': {
          const targetTabId = classification.tabId;

          if (typeof targetTabId !== 'number') {
            throw new Error('활성 탭 ID를 확인할 수 없습니다.');
          }

          const parsed = await harvestArxivContext(targetTabId);

          if (isStale()) return;

          console.log('[App] 파싱 진단:', parsed.diagnostics);

          // 네트워크 없이 끝나는 링크 처리(HTML의 DOI/arXiv ID, IndexedDB 캐시)를 먼저 반영.
          // 아직 모르는 항목만 job.pending에 남는다.
          const linkJob = await prepareReferenceLinks(parsed.references);

          if (isStale()) return;

          citationData = parsed;
          viewStatus = 'SUPPORTED';

          // 나머지는 화면을 띄운 뒤 OpenAlex로 조회
          startLinkResolution(linkJob, currentPaperId);
          break;
        }

        case 'ARXIV_ABSTRACT_OR_PDF':
          citationData = null;
          viewStatus = 'ARXIV_PDF_OR_ABS';
          break;

        default:
          // GENERAL_WEB, UNSUPPORTED_SCHEME 등 그 외 모든 경우
          citationData = null;
          viewStatus = 'UNSUPPORTED';
      }
    } catch (err) {
      if (isStale()) return;
      console.error('[App] 탭 컨텍스트 초기화 실패:', err);
      citationData = null;
      errorMessage = err instanceof Error ? err.message : String(err);
      viewStatus = 'ERROR';
    }
  }

  /**
   * arXiv PDF/abs 페이지를 HTML 버전으로 전환해 새 탭으로 엽니다.
   */
  function openArxivHtml() {
    if (!currentPaperId) return;
    const htmlUrl = `https://arxiv.org/html/${currentPaperId}`;
    if (chrome.tabs?.create) {
      chrome.tabs.create({ url: htmlUrl });
    } else {
      window.open(htmlUrl, '_blank');
    }
  }

  onMount(() => {
    initTabContext();

    // 사용자가 크롬 탭을 전환하거나 페이지를 새로고침/이동했을 때 자동 동기화

    /**
     * @param {number} _tabId
     * @param {{ status?: string, url?: string }} changeInfo
     * @param {{ active?: boolean }} [tab]
     */
    const handleTabUpdated = (_tabId, changeInfo, tab) => {
      // 백그라운드 탭의 로딩 완료는 무시하고, 활성 탭의 로딩 완료만 처리
      if (changeInfo.status === 'complete' && tab?.active) {
        initTabContext();
      }
    };

    /**
     * @param {{ tabId: number, windowId: number }} _activeInfo
     */
    const handleTabActivated = (_activeInfo) => {
      initTabContext();
    };

    if (chrome.tabs?.onUpdated) {
      chrome.tabs.onUpdated.addListener(handleTabUpdated);
    }
    if (chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener(handleTabActivated);
    }

    return () => {
      if (chrome.tabs?.onUpdated) {
        chrome.tabs.onUpdated.removeListener(handleTabUpdated);
      }
      if (chrome.tabs?.onActivated) {
        chrome.tabs.onActivated.removeListener(handleTabActivated);
      }
    };
  });
</script>

<main class="app-shell">
  {#if viewStatus === 'INITIALIZING'}
    <div class="state-container">
      <div class="spinner"></div>
      <p class="state-title">논문 DOM 구조 및 인용 맥락 분석 중...</p>
      <span class="state-sub">HTML 요소를 파싱하고 있습니다.</span>
    </div>

  {:else if viewStatus === 'SUPPORTED'}
    <!-- 지원되는 arXiv HTML 논문: 대화형 패널 렌더링 -->
    <ChatPanel 
      paperId={currentPaperId}
      citationData={citationData}
      currentUrl={currentUrl}
    />

  {:else if viewStatus === 'ARXIV_PDF_OR_ABS'}
    <!-- arXiv 페이지지만 HTML 버전이 아닐 때 안내 화면 -->
    <div class="state-container">
      <div class="icon">📄</div>
      <p class="state-title">arXiv HTML 버전이 필요합니다</p>
      <p class="state-desc">
        현재 페이지는 PDF 뷰어 또는 요약 페이지입니다. Cite-Path-Tracer의 DOM 분석 및 인용 추적 기능을 사용하려면 HTML 뷰어 페이지로 이동해야 합니다.
      </p>
      {#if currentPaperId}
        <button class="action-btn" onclick={openArxivHtml}>
          HTML 버전 열기 ({currentPaperId})
        </button>
      {/if}
    </div>

  {:else if viewStatus === 'ERROR'}
    <!-- 파싱/탭 감지 중 예외 발생: 무한 로딩 대신 원인을 노출하고 재시도 제공 -->
    <div class="state-container">
      <div class="icon">⚠️</div>
      <p class="state-title">문서를 분석하지 못했습니다</p>
      <p class="state-desc">{errorMessage}</p>
      <button class="secondary-btn" onclick={initTabContext}>
        다시 시도
      </button>
    </div>

  {:else}
    <!-- 일반 웹페이지 또는 미지원 스킴 -->
    <div class="state-container">
      <div class="icon">🌐</div>
      <p class="state-title">지원되지 않는 페이지</p>
      <p class="state-desc">
        arXiv HTML 논문(<code>arxiv.org/html/...</code>) 페이지로 이동하면 인용 맥락 분석 도구가 자동으로 활성화됩니다.
      </p>
      <button class="secondary-btn" onclick={initTabContext}>
        현재 탭 다시 감지
      </button>
    </div>
  {/if}
</main>

<style>
  :global(html, body) {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }

  .app-shell {
    width: 100%;
    height: 100vh;
    display: flex;
    flex-direction: column;
    background-color: #ffffff;
    box-sizing: border-box;
  }

  .state-container {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    text-align: center;
    background-color: #f8fafc;
  }

  .icon {
    font-size: 36px;
    margin-bottom: 12px;
  }

  .state-title {
    font-size: 15px;
    font-weight: 700;
    color: #1e293b;
    margin: 0 0 8px 0;
  }

  .state-desc {
    font-size: 12px;
    line-height: 1.6;
    color: #64748b;
    margin: 0 0 16px 0;
    max-width: 280px;
  }

  .state-sub {
    font-size: 12px;
    color: #94a3b8;
  }

  .action-btn {
    background-color: #0056b3;
    color: #ffffff;
    border: none;
    border-radius: 6px;
    padding: 8px 16px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.2s;
  }

  .action-btn:hover {
    background-color: #004085;
  }

  .secondary-btn {
    background-color: #e2e8f0;
    color: #334155;
    border: none;
    border-radius: 6px;
    padding: 8px 14px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .secondary-btn:hover {
    background-color: #cbd5e1;
  }

  .spinner {
    width: 28px;
    height: 28px;
    border: 3px solid #e2e8f0;
    border-top-color: #0056b3;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    margin-bottom: 14px;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  code {
    background-color: #e2e8f0;
    padding: 2px 4px;
    border-radius: 4px;
    font-size: 11px;
    color: #0f172a;
  }
</style>