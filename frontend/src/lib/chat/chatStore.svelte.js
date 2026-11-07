// 파일명 권장: frontend/src/lib/chat/chatStore.svelte.js
import { sendRagQuery } from './ragClient';

/**
 * @typedef {'IDLE' | 'LOCAL_SEARCH' | 'FALLBACK' | 'GENERATING'} RagStatus
 * @typedef {{ id: string, role: 'user' | 'bot', content: string }} ChatMessage
 */

/**
 * 논문별 채팅 상태 스토어를 생성합니다.
 * @param {string} paperId
 * @param {Array<any>} [initialCitations=[]]
 */
export function createChatStore(paperId, initialCitations = []) {
  /** @type {ChatMessage[]} */
  let messages = $state([
    {
      id: 'welcome',
      role: 'bot',
      content: `논문(**${paperId}**)의 인용 맥락 파싱이 완료되었습니다. 이 논문이 특정 문헌을 왜 인용했는지 질문해보세요.`
    }
  ]);

  /** @type {RagStatus} */
  let ragStatus = $state('IDLE');

  /**
   * 사용자 질문을 전송하고 봇 응답을 추가합니다.
   * @param {string} userPrompt
   */
  async function askQuestion(userPrompt) {
    if (!userPrompt.trim() || ragStatus !== 'IDLE') return;

    // 사용자 질문 추가
    const userMsgId = String(Date.now());
    messages.push({ id: userMsgId, role: 'user', content: userPrompt });

    try {
      const answer = await sendRagQuery({
        query: userPrompt,
        paperId,
        citations: initialCitations,
        onStatusChange: (status) => {
          ragStatus = status;
        }
      });

      // 봇 답변 추가
      messages.push({ id: String(Date.now() + 1), role: 'bot', content: answer });
    } catch (error) {
      messages.push({ 
        id: String(Date.now() + 1), 
        role: 'bot', 
        content: '답변을 생성하는 도중 오류가 발생했습니다. 다시 시도해 주세요.' 
      });
    } finally {
      ragStatus = 'IDLE';
    }
  }

  return {
    get messages() { return messages; },
    get ragStatus() { return ragStatus; },
    askQuestion
  };
}