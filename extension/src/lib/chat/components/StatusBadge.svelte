<script>
  /**
   * @typedef {'IDLE' | 'PLANNING' | 'LOCAL_SEARCH' | 'GENERATING'} RagStatus
   */

  /**
   * @type {{
   *   status: RagStatus
   * }}
   */
  let { status } = $props();

  /** @type {Record<string, string>} */
  const statusMap = {
    PLANNING: '🧭 검색 계획을 세우는 중...',
    LOCAL_SEARCH: '🔎 로컬에서 근거를 검색하는 중...',
    GENERATING: '✍️ 답변 생성 중...'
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