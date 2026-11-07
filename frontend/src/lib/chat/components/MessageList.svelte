<!-- frontend/src/lib/chat/components/MessageList.svelte -->
<script>
  import { tick } from 'svelte';

  /**
   * @typedef {{ id: string, role: 'user' | 'bot', content: string }} MessageItem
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