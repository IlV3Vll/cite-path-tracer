<script>
  import { untrack } from 'svelte';
  // 1. 개별 논문 단위 생성자 대신, 전역/세션 Trail 스토어 인스턴스를 가져옵니다.
  import { trailChatStore } from '../chatStore.svelte';
  import MessageList from './MessageList.svelte';
  import StatusBadge from './StatusBadge.svelte';
  import InputArea from './InputArea.svelte';
  import ReferencePopover from './references/ReferencePopover.svelte';

  /**
   * @type {{
   *   paperId: string,
   *   citationData?: {
   *     title?: string,
   *     citations?: Array<any>,
   *     references?: Record<string, any>,
   *     sections?: Array<any>
   *   }
   *  currentUrl : string
   * }}
   */
  let { paperId, citationData, currentUrl, } = $props();

  // 2. paperId나 citationData가 바뀌면 Trail에 현재 문서를 '방문 등록'하고 전역 캐시에 캐싱
  $effect(() => {
    // 추적 대상은 paperId / citationData(객체 교체) / currentUrl 뿐.
    // OpenAlex 링크가 하나씩 채워질 때마다 이 effect가 다시 돌면 IndexedDB를 매번 다시 쓰게 되므로
    // 나머지는 untrack으로 읽는다. (링크 반영은 referenceLinkResolver가 따로 patchReferences 한다)
    const id = paperId;
    const data = citationData;
    const url = currentUrl;
    if (!id) return;

    untrack(() => {
      trailChatStore.registerPaper({
        paperId: id,
        arxivId: id,
        title: data?.title || id,
        sourceUrl: url,
        // $state 프록시는 IndexedDB(structured clone)에 그대로 저장할 수 없으므로 snapshot으로 변환
        citations: $state.snapshot(data?.citations || []),
        references: $state.snapshot(data?.references || {}),
        sections: $state.snapshot(data?.sections || []),
      });
    });
  });

  /**
   * @param {string} text
   */
  function handleSend(text) {
    trailChatStore.askQuestion(text);
  }
</script>

<div class="chat-panel">
  <header class="panel-header">
    <div class="header-top">
      <div class="title-label">Active Trail Exploration</div>
      <!-- 탐색 궤적 초기화 버튼 -->
      <button class="reset-btn" onclick={() => trailChatStore.resetTrail()} title="새 탐색 세션 시작">
        New Trail
      </button>
    </div>

    <!-- 3. 현재까지 밟아온 탐색 궤적(Trail Path) 렌더링 -->
    <div class="trail-breadcrumbs">
      {#each trailChatStore.trailNodes as node, idx}
        <span class="trail-chip" class:active={node.paperId === paperId} title={node.title}>
          {idx + 1}. {node.paperId}
        </span>
        {#if idx < trailChatStore.trailNodes.length - 1}
          <span class="trail-arrow">→</span>
        {/if}
      {/each}
    </div>

    <div class="paper-title" title={citationData?.title}>
      {paperId} {citationData?.title ? `· ${citationData.title}` : ''}
    </div>

    <ReferencePopover
      references={citationData?.references || {}}
    />
  </header>

  <!-- 4. Trail 세션에 누적된 대화와 상태 바인딩 -->
  <MessageList messages={trailChatStore.messages} />

  <StatusBadge status={trailChatStore.ragStatus} />

  <InputArea 
    disabled={trailChatStore.ragStatus !== 'IDLE'} 
    onSend={handleSend} 
  />
</div>

<style>
  .chat-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    background-color: #f8fafc;
  }
  .panel-header {
    padding: 10px 14px;
    background: #ffffff;
    border-bottom: 1px solid #e2e8f0;
  }
  .header-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .title-label {
    font-size: 10px;
    font-weight: 700;
    color: #64748b;
    text-transform: uppercase;
  }
  .reset-btn {
    font-size: 10px;
    padding: 2px 6px;
    border: 1px solid #cbd5e1;
    background: #f1f5f9;
    border-radius: 4px;
    cursor: pointer;
    color: #475569;
  }
  .reset-btn:hover {
    background: #e2e8f0;
  }
  .trail-breadcrumbs {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
  }
  .trail-chip {
    font-size: 11px;
    padding: 1px 6px;
    background: #e2e8f0;
    color: #475569;
    border-radius: 10px;
    white-space: nowrap;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .trail-chip.active {
    background: #dbeafe;
    color: #1d4ed8;
    font-weight: 600;
  }
  .trail-arrow {
    font-size: 10px;
    color: #94a3b8;
  }
  .paper-title {
    font-size: 13px;
    font-weight: 700;
    color: #0056b3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-top: 6px;
  }
</style>