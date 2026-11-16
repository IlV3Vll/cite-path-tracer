import { sendRagQuery } from './ragClient';
import type { CitationItem, PaperSection } from '../hopper/arxiv/arxivParser';
import { globalPaperCache } from '../store/globalPaperCache';
import { buildCachedPaper } from '../store/paperModel';
import { searchTrail } from '../retrieval/localSearch';
import { toEvidenceItems, type EvidenceItem } from '../retrieval/evidence';
import type { ReferenceItem } from '../types';

export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'GENERATING';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  content: string;
  graphData?: any[];
  /** 로컬 검색으로 찾은 근거(서버로 전송되지 않음). 모델 답변과 구분해 표시한다. */
  evidence?: EvidenceItem[];
}

export interface TrailNode {
  paperId: string;
  doi?: string;
  title?: string;
  url?: string;
  visitedAt: number;
}

export interface PaperPayload {
  paperId: string;
  arxivId?: string;
  doi?: string;
  openAlexId?: string;
  title?: string;
  sourceUrl: string;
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
      content: '탐색 세션이 시작되었습니다. 현재 읽고 있는 논문에 대해 질문해보세요.',
    },
  ]);

  let ragStatus = $state<RagStatus>('IDLE');
  let trailNodes = $state<TrailNode[]>([]);
  let activePaperId = $state<string>('');
  let currentDoi = $state<string | undefined>(undefined);
  let currentTitle = $state<string | undefined>(undefined);
  let currentUrl = $state<string | undefined>(undefined);

  // server.py 세션 캐싱의 키가 되는 tabId
  const tabId = `tab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  /**
   * 새 논문 탭 진입 시 호출:
   * 대화 기록을 초기화하지 않고, 전역 IndexedDB 캐시 등록 및 Trail 궤적 갱신
   */
  async function registerPaper(payload: PaperPayload): Promise<void> {
    const { paperId, doi, title, sourceUrl } = payload;

    if (!paperId) return;

    activePaperId = paperId;
    currentDoi = doi;
    currentTitle = title;
    currentUrl = sourceUrl;

    // 1. 파서 결과(섹션·문단·인용)를 저장 모델로 변환 (chunk, referenceIds, citations)
    const cachedPaper = buildCachedPaper(payload);

    // 2. IndexedDB 캐싱
    try {
      await globalPaperCache.upsertPaper(cachedPaper);
    } catch (err) {
      console.warn(
        '[trailChatStore] IndexedDB 캐싱 중 경고:',
        err
      );
    }

    // 3. Trail 궤적 갱신
    const exists = trailNodes.some(
      (node) => node.paperId === paperId
    );

    if (!exists) {
      trailNodes.push({
        paperId,
        doi,
        title,
        url: sourceUrl,
        visitedAt: Date.now(),
      });

      if (trailNodes.length > 1) {
        messages.push({
          id: `sys_${Date.now()}`,
          role: 'bot',
          content: `새로운 논문(${title || paperId})이 Trail에 추가되었습니다.`,
        });
      }
    }
  }



  /**
   * Trail에 엮인 모든 문서를 종합하여 server.py로 스트리밍 RAG 질의 수행
   */
  async function askQuestion(userPrompt: string): Promise<void> {
    const trimmedPrompt = userPrompt.trim();
    if (!trimmedPrompt || ragStatus !== 'IDLE') return;

    // 1. 사용자 메시지 추가
    messages.push({
      id: `user_${Date.now()}`,
      role: 'user',
      content: trimmedPrompt,
    });

    // 2. 스트리밍 토큰이 채워질 빈 봇 메시지 미리 추가
    const botMsgId = `bot_${Date.now()}`;
    messages.push({
      id: botMsgId,
      role: 'bot',
      content: '',
    });

    try {
      // 3. 로컬 검색: Trail 범위의 chunk를 질문과 가까운 순서로 찾는다. 이 단계는 서버로 아무것도 보내지 않는다.
      ragStatus = 'LOCAL_SEARCH';
      let retrieval;
      try {
        retrieval = await searchTrail(
          trimmedPrompt,
          trailNodes.map((node) => node.paperId)
        );
      } catch (searchError: any) {
        // 로컬 검색 실패 시 서버로 대신 질의하지 않는다(서버 폴백은 D-1에 따라 두지 않는다).
        console.error('[trailChatStore] 로컬 검색 실패:', searchError);
        const failed = messages.find((m) => m.id === botMsgId);
        if (failed) {
          failed.content =
            `로컬 검색에 실패했습니다: ${searchError?.message || searchError}\n` +
            '모델 파일이 없다면 frontend에서 `npm run model:install -- <원본 디렉터리>` 실행 후 다시 빌드하세요.';
        }
        return;
      }
      const target = messages.find((m) => m.id === botMsgId);

      if (retrieval.contexts.length === 0) {
        // 근거가 없으면 서버 호출도 하지 않는다(빈 근거로 답변을 생성하지 않는다).
        if (target) {
          target.content =
            '근거 부족: 현재 Trail에서 검색할 본문(chunk)을 찾지 못했습니다. 논문 페이지를 연 뒤 파싱이 끝나면 다시 질문해 주세요.';
        }
        return;
      }

      if (target) {
        target.evidence = toEvidenceItems(
          retrieval.contexts,
          new Map(trailNodes.map((node) => [node.paperId, node.title]))
        );
      }

      // 4. 임시: 서버 API 계약(근거 chunk 전송)이 확정되기 전이라 기존 호출을 그대로 둔다.
      //    따라서 위 근거는 서버 답변 생성에 사용되지 않는다. server.py 사양에 맞춘 payload 및 콜백 전달.
      ragStatus = 'GENERATING';
      await sendRagQuery({
        payload: {
          tabId,
          doi: currentDoi || null,
          prompt: trimmedPrompt,
          url: currentUrl || null,
          title: currentTitle || null,
        },
        callbacks: {
          onStatusChange: (status) => {
            ragStatus = status;
          },
          onChunk: (chunk: string) => {
            // Svelte 5 반응형: 해당 메시지 content에 청크 실시간 누적
            const target = messages.find((m) => m.id === botMsgId);
            if (target) {
              target.content += chunk;
            }
          },
          onGraphData: (graphData: any[]) => {
            const target = messages.find((m) => m.id === botMsgId);
            if (target) {
              target.graphData = graphData;
            }
          },
        },
      });
    } catch (error: any) {
      console.error('[trailChatStore] RAG 질의 실패:', error);
      const target = messages.find((m) => m.id === botMsgId);
      if (target) {
        target.content = `답변을 생성하는 도중 오류가 발생했습니다: ${error.message || error}`;
      }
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
    currentDoi = undefined;
    currentTitle = undefined;
    currentUrl = undefined;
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