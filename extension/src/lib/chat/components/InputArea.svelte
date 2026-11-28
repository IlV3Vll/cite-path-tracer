<!-- extension/src/lib/chat/components/InputArea.svelte -->
<script>
  /**
   * @type {{
   *   disabled?: boolean,
   *   onSend: (text: string) => void
   * }}
   */
  let { disabled = false, onSend } = $props();

  let text = $state('');

  function handleSubmit() {
    if (!text.trim() || disabled) return;
    onSend(text);
    text = '';
  }

  /**
   * @param {KeyboardEvent} e
   */
  function handleKeydown(e) {
    // 한글 입력 중(IME 조합 중) Enter 키 이벤트 중복 발생 방지
    if (e.isComposing) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }
</script>

<footer class="input-container">
  <textarea
    class="text-box"
    placeholder="예: 이 논문에서 [1] 문헌을 인용한 이유가 뭐야?"
    bind:value={text}
    onkeydown={handleKeydown}
    {disabled}
  ></textarea>
  <button class="send-button" onclick={handleSubmit} disabled={disabled || !text.trim()}>
    전송
  </button>
</footer>

<style>
  .input-container {
    padding: 10px 12px;
    background: #ffffff;
    border-top: 1px solid #e2e8f0;
    display: flex;
    gap: 8px;
  }
  .text-box {
    flex: 1;
    height: 42px;
    padding: 8px 10px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    font-size: 13px;
    resize: none;
    outline: none;
  }
  .text-box:focus {
    border-color: #0056b3;
  }
  .send-button {
    padding: 0 16px;
    background: #0056b3;
    color: #ffffff;
    border: none;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .send-button:disabled {
    background: #cbd5e1;
    cursor: not-allowed;
  }
</style>