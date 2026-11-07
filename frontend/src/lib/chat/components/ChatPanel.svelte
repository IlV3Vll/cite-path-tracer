<!-- frontend/src/lib/chat/components/ChatPanel.svelte -->
<script>
  import { createChatStore } from '../chatStore.svelte.js';
  import MessageList from './MessageList.svelte';
  import StatusBadge from './StatusBadge.svelte';
  import InputArea from './InputArea.svelte';

  /**
   * @type {{
   *   paperId: string,
   *   citationData?: {
   *     title?: string,
   *     citations?: Array<any>,
   *     references?: Record<string, any>, // 이 줄을 추가합니다.
   *     sections?: Array<any>
   *   }
   * }}
   */
  let { paperId, citationData } = $props();

  // 1. $derived로 감싸 prop 변경 시 스토어도 반응형으로 재생성되도록 처리 (state_referenced_locally 해결)
  let chat = $derived(createChatStore(paperId, citationData?.citations || []));

  /**
   * 2. JSDoc으로 파라미터 타입을 명시한 핸들러 (text 암시적 any 해결)
   * @param {string} text
   */
  function handleSend(text) {
    chat.askQuestion(text);
  }
</script>

<div class="chat-panel">
  <header class="panel-header">
    <div class="title-label">Target Document</div>
    <div class="paper-title" title={citationData?.title}>
      {paperId} {citationData?.title ? `· ${citationData.title}` : ''}
    </div>
    <div class="cite-meta">
      참고문헌 {new Set(Object.keys(citationData?.references || {}).map(k => k.replace(/^bib\./, ''))).size}편 중 
      {new Set((citationData?.citations || []).map(c => c.citationKey.replace(/^bib\./, ''))).size}편 인용됨 
      (총 {citationData?.citations?.length || 0}회 언급)
    </div>
  </header>

  <MessageList messages={chat.messages} />

  <StatusBadge status={chat.ragStatus} />

  <InputArea 
    disabled={chat.ragStatus !== 'IDLE'} 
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
  .title-label {
    font-size: 10px;
    font-weight: 700;
    color: #64748b;
    text-transform: uppercase;
  }
  .paper-title {
    font-size: 13px;
    font-weight: 700;
    color: #0056b3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-top: 2px;
  }
  .cite-meta {
    font-size: 11px;
    color: #059669;
    margin-top: 2px;
  }
</style>