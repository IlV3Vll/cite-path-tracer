<script>
  import { tick } from 'svelte';

  /**
   * @typedef {{ evidenceId: string, paperId: string, paperTitle: string, chunkId: string, sectionHeading?: string, rank: number, score: number, preview: string, source?: 'abstract' }} EvidenceItem
   * @typedef {{ id: string, role: 'user' | 'bot', content: string, evidence?: EvidenceItem[], evidenceSent?: boolean, noEvidence?: boolean, searchQueries?: string[], planFallback?: boolean }} MessageItem
   */

  /**
   * @type {{
   *   messages: MessageItem[]
   * }}
   */
  let { messages = [] } = $props();

  /** @type {HTMLDivElement | undefined} */
  let listElement = $state();

  $effect(() => {
    // messages 배열의 변경을 추적
    if (messages.length && listElement) {
      // DOM이 새 메시지를 렌더링한 직후 바닥으로 스크롤 이동
      tick().then(() => {
        if (listElement) {
          listElement.scrollTop = listElement.scrollHeight;
        }
      });
    }
  });
</script>

<div class="message-list" bind:this={listElement}>
  {#each messages as msg (msg.id)}
    <div class="message {msg.role === 'user' ? 'msg-user' : 'msg-bot'}">
      <div class="bubble-content">
        {msg.content}
      </div>
      {#if msg.noEvidence}
        <div class="evidence-note">논문 근거 없이 일반 지식으로 답한 내용입니다.</div>
      {/if}
      {#if msg.evidence && msg.evidence.length > 0}
        <details class="evidence">
          <summary>
            {msg.evidenceSent
              ? `서버로 보낸 근거 ${msg.evidence.length}건`
              : `검색된 근거 ${msg.evidence.length}건 (서버로 전송되지 않음)`}
          </summary>
          {#if msg.searchQueries && msg.searchQueries.length > 0}
            <div class="evidence-note">검색어: {msg.searchQueries.join(' · ')}</div>
          {:else if msg.planFallback}
            <div class="evidence-note">검색 계획을 받지 못해 질문 그대로 검색했습니다.</div>
          {/if}
          <ol>
            {#each msg.evidence as item (item.paperId + '#' + item.chunkId)}
              <li>
                <div class="evidence-meta">
                  [{item.evidenceId}] {item.paperTitle}{item.sectionHeading ? ` · ${item.sectionHeading}` : ''}
                  <span class="evidence-score">{item.source === 'abstract' ? '초록' : `유사도 ${item.score.toFixed(3)}`}</span>
                </div>
                <div class="evidence-text">{item.preview}</div>
              </li>
            {/each}
          </ol>
        </details>
      {/if}
    </div>
  {/each}
</div>

<style>
  .message-list {
    flex: 1;
    overflow-y: auto;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .message {
    max-width: 88%;
    padding: 9px 13px;
    border-radius: 8px;
    font-size: 13px;
    line-height: 1.5;
    word-break: break-word;
    white-space: pre-wrap;
  }
  .evidence {
    margin-top: 8px;
    font-size: 12px;
    color: #475569;
    white-space: normal;
  }
  .evidence summary {
    cursor: pointer;
  }
  .evidence ol {
    margin: 6px 0 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .evidence-note {
    margin-top: 6px;
    font-size: 12px;
    color: #64748b;
    white-space: normal;
  }
  .evidence-meta {
    font-weight: 600;
  }
  .evidence-score {
    margin-left: 6px;
    font-weight: 400;
    color: #64748b;
  }
  .evidence-text {
    color: #334155;
  }
  .msg-user {
    align-self: flex-end;
    background-color: #0056b3;
    color: #ffffff;
    border-bottom-right-radius: 2px;
  }
  .msg-bot {
    align-self: flex-start;
    background-color: #ffffff;
    color: #1e293b;
    border: 1px solid #e2e8f0;
    border-bottom-left-radius: 2px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
</style>