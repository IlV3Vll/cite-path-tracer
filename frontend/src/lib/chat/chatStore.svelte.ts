import { sendRagQuery } from './ragClient';
import type { CitationItem, PaperSection, ReferenceItem } from '../hopper/arxivParser';
import { globalPaperCache } from '../store/globalPaperCache';
import type { CachedPaper } from '../types';

export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'FALLBACK' | 'GENERATING';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  content: string;
}

export interface TrailNode {
  paperId: string;
  title?: string;
  visitedAt: number;
}

export interface PaperPayload {
  paperId: string;
  title?: string;
  sourceUrl?: string;
  citations?: CitationItem[];
  references?: Record<string, ReferenceItem>;
  sections?: PaperSection[];
}

export interface TrailChatStore {
  readonly messages: ChatMessage[];
  readonly ragStatus: RagStatus;
  readonly trailNodes: TrailNode[];
  readonly activePaperId: string;
  registerPaper: (payload: PaperPayload) => Promise<void>;
  askQuestion: (userPrompt: string) => Promise<void>;
  resetTrail: () => void;
}

function createTrailChatStore(): TrailChatStore {
  let messages = $state<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'bot',
      content: '탐색 세션이 시작되었습니다. 읽고 있는 논문 및 인용한 선행 연구에 대해 자유롭게 질문해보세요.',
    },
  ]);

  let ragStatus = $state<RagStatus>('IDLE');
  let trailNodes = $state<TrailNode[]>([]);
  let activePaperId = $state<string>('');

  /**
   * 새 논문 탭 진입 시 호출:
   * 대화 기록을 초기화하지 않고, 전역 IndexedDB 캐시 등록 및 Trail 궤적 갱신
   */
  async function registerPaper(payload: PaperPayload): Promise<void> {
    const { paperId, title, sourceUrl, citations = [], sections = [] } = payload;
    if (!paperId) return;

    activePaperId = paperId;

    // 1. IndexedDB 규격에 맞게 청크 포맷 통일
    const chunks: CachedPaper['chunks'] =
      sections.length > 0
        ? sections.flatMap((sec) =>
            sec.paragraphs.map((para, idx) => ({
              chunkId: `${sec.sectionId}_p${idx}`,
              section: sec.heading,
              text: para,
            }))
          )
        : citations.map((c) => ({
            chunkId: c.citationKey,
            section: c.sectionHeading || 'Citations',
            text: c.contextSentence || '', // contextText -> contextSentence 수정
          }));

    // 2. 전역 IndexedDB 캐시에 저장
    try {
      const existing = await globalPaperCache.getPaper(paperId);
      if (!existing) {
        await globalPaperCache.setPaper({
          paperId,
          title: title || paperId,
          sourceUrl: sourceUrl || `https://arxiv.org/html/${paperId}`,
          parsedAt: Date.now(),
          chunks,
        });
      }
    } catch (err) {
      console.warn('[trailChatStore] IndexedDB 캐싱 중 경고:', err);
    }

    // 3. Trail 궤적 노드 추가 (중복 방지)
    const exists = trailNodes.some((node) => node.paperId === paperId);
    if (!exists) {
      trailNodes.push({
        paperId,
        title,
        visitedAt: Date.now(),
      });

      if (trailNodes.length > 1) {
        messages.push({
          id: `sys_${Date.now()}`,
          role: 'bot',
          content: `새로운 논문(**${paperId}**)으로 이동했습니다. 이전 논문들의 맥락과 함께 연쇄 질의가 가능합니다.`,
        });
      }
    }
  }

  /**
   * Trail에 엮인 모든 문서를 종합하여 RAG 질의 수행
   */
  async function askQuestion(userPrompt: string): Promise<void> {
    const trimmedPrompt = userPrompt.trim();
    if (!trimmedPrompt || ragStatus !== 'IDLE') return;

    messages.push({
      id: `user_${Date.now()}`,
      role: 'user',
      content: trimmedPrompt,
    });

    try {
      const trailPaperIds = trailNodes.map((n) => n.paperId);

      const answer = await sendRagQuery({
        query: trimmedPrompt,
        paperId: activePaperId,
        trailPaperIds,
        onStatusChange: (status: Exclude<RagStatus, 'IDLE'>) => {
          ragStatus = status;
        },
      });

      messages.push({
        id: `bot_${Date.now()}`,
        role: 'bot',
        content: answer,
      });
    } catch (error) {
      console.error('[trailChatStore] RAG 질의 실패:', error);
      messages.push({
        id: `bot_${Date.now()}`,
        role: 'bot',
        content: '답변을 생성하는 도중 오류가 발생했습니다. 다시 시도해 주세요.',
      });
    } finally {
      ragStatus = 'IDLE';
    }
  }

  function resetTrail(): void {
    messages = [
      {
        id: 'welcome',
        role: 'bot',
        content: '새로운 탐색 세션이 시작되었습니다. 질문을 입력해주세요.',
      },
    ];
    trailNodes = [];
    activePaperId = '';
    ragStatus = 'IDLE';
  }

  return {
    get messages() {
      return messages;
    },
    get ragStatus() {
      return ragStatus;
    },
    get trailNodes() {
      return trailNodes;
    },
    get activePaperId() {
      return activePaperId;
    },
    registerPaper,
    askQuestion,
    resetTrail,
  };
}

export const trailChatStore = createTrailChatStore();