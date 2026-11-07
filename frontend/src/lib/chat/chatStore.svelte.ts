import { sendRagQuery } from './ragClient';
import type { CitationItem } from '../hopper/arxivParser';

export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'FALLBACK' | 'GENERATING';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  content: string;
}

export interface ChatStore {
  readonly messages: ChatMessage[];
  readonly ragStatus: RagStatus;
  askQuestion: (userPrompt: string) => Promise<void>;
}

/**
 * 논문별 채팅 상태 스토어를 생성합니다. (Svelte 5 Runes)
 * @param paperId 논문 ID
 * @param initialCitations 논문에서 추출된 인용 정보 목록
 */
export function createChatStore(
  paperId: string,
  initialCitations: CitationItem[] = []
): ChatStore {
  let messages = $state<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'bot',
      content: `논문(**${paperId}**)의 인용 맥락 파싱이 완료되었습니다. 이 논문이 특정 문헌을 왜 인용했는지 질문해보세요.`,
    },
  ]);

  let ragStatus = $state<RagStatus>('IDLE');

  async function askQuestion(userPrompt: string): Promise<void> {
    const trimmedPrompt = userPrompt.trim();
    if (!trimmedPrompt || ragStatus !== 'IDLE') return;

    // 1. 사용자 질문 추가
    const userMsgId = `user_${Date.now()}`;
    messages.push({
      id: userMsgId,
      role: 'user',
      content: trimmedPrompt,
    });

    try {
      // 2. RAG 검색 및 응답 요청
      const answer = await sendRagQuery({
        query: trimmedPrompt,
        paperId,
        citations: initialCitations,
        onStatusChange: (status: RagStatus) => {
          ragStatus = status;
        },
      });

      // 3. 봇 답변 추가
      messages.push({
        id: `bot_${Date.now()}`,
        role: 'bot',
        content: answer,
      });
    } catch (error) {
      console.error('[chatStore] RAG 질의 실패:', error);
      messages.push({
        id: `bot_${Date.now()}`,
        role: 'bot',
        content: '답변을 생성하는 도중 오류가 발생했습니다. 다시 시도해 주세요.',
      });
    } finally {
      ragStatus = 'IDLE';
    }
  }

  return {
    get messages() {
      return messages;
    },
    get ragStatus() {
      return ragStatus;
    },
    askQuestion,
  };
}