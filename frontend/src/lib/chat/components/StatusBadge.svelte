<!-- frontend/src/lib/chat/components/StatusBadge.svelte -->
<script>
  /**
   * @typedef {'IDLE' | 'LOCAL_SEARCH' | 'FALLBACK' | 'GENERATING'} RagStatus
   */

  /**
   * @type {{
   *   status: RagStatus
   * }}
   */
  let { status } = $props();

  /** @type {Record<string, string>} */
  const statusMap = {
    LOCAL_SEARCH: '🔍 로컬 Reading Trail 본문 검색 중...',
    FALLBACK: '🌐 공용 그래프 DB (Kùzu/DuckDB) Fallback 조회 중...',
    GENERATING: '✍️ 인용 맥락 기반 답변 생성 중...'
  };
</script>

{#if status !== 'IDLE' && statusMap[status]}
  <div class="status-container">
    <span class="pulse-dot"></span>
    <span class="status-text">{statusMap[status]}</span>
  </div>
{/if}

<style>
  .status-container {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: center;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    color: #1d4ed8;
    font-size: 11px;
    padding: 4px 10px;
    border-radius: 12px;
    margin: 4px 0;
  }
  .pulse-dot {
    width: 6px;
    height: 6px;
    background: #2563eb;
    border-radius: 50%;
    animation: blink 1.2s infinite ease-in-out;
  }
  @keyframes blink {
    0%, 100% { opacity: 0.3; }
    50% { opacity: 1; }
  }
</style>