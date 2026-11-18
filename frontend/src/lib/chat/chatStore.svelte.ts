import { sendChat } from './ragClient';
import { buildChatPayload } from './chatPayload';
import type { CitationItem, PaperSection } from '../hopper/arxiv/arxivParser';
import { globalPaperCache } from '../store/globalPaperCache';
import { buildCachedPaper } from '../store/paperModel';
import { searchTrail } from '../retrieval/localSearch';
import { toEvidenceItems, type EvidenceItem } from '../retrieval/evidence';
import { chunkKey, type RetrievalResult } from '../retrieval/types';
import type { ReferenceItem } from '../types';

export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'GENERATING';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  content: string;
  /** 로컬 검색으로 찾은 근거. 모델 답변과 구분해 표시한다. */
  evidence?: EvidenceItem[];
  /** 위 근거가 담긴 요청이 서버로 실제 나갔는지. 요청 전에 실패하면 false다. */
  evidenceSent?: boolean;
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

/** 전송 범위 고지(docs/02 §2.9, D-13, D-14). 질문과 검색된 근거 문단이 서버로 전송된다. */
const DISCLOSURE =
  '※ 질문하면 질문 내용과 로컬에서 검색한 근거 문단(참고문헌 서지정보 포함)이 생성 서버로 전송되고, 서버가 외부 LLM 제공자에 전달할 수 있습니다. 서버는 질문과 답변을 대화 이력으로 저장하며 근거 문단은 저장하지 않습니다.';

function createTrailChatStore(): TrailChatStore {
  let messages = $state<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'bot',
      content: `탐색 세션이 시작되었습니다. 현재 읽고 있는 논문에 대해 질문해보세요.\n${DISCLOSURE}`,
    },
  ]);

  let ragStatus = $state<RagStatus>('IDLE');
  let trailNodes = $state<TrailNode[]>([]);
  let activePaperId = $state<string>('');

  // 서버 대화 키. Trail과 1:1이며 resetTrail에서 새로 만든다(KI-5). 근거 ID 순번(turn)도 대화마다 센다.
  let conversationId = crypto.randomUUID();
  let turn = 0;

  /**
   * 새 논문 탭 진입 시 호출:
   * 대화 기록을 초기화하지 않고, 전역 IndexedDB 캐시 등록 및 Trail 궤적 갱신
   */
  async function registerPaper(payload: PaperPayload): Promise<void> {
    const { paperId, doi, title, sourceUrl } = payload;

    if (!paperId) return;

    activePaperId = paperId;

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
   * 질문 처리: Trail 범위 로컬 검색 → 근거 payload 구성(D-13) → 생성 서버(/v1/chat) 스트리밍 답변.
   * 로컬 검색에 실패하거나 근거가 없으면 서버를 호출하지 않는다.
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
      let retrieval: RetrievalResult;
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

      // 4. 근거 payload 구성(D-13): 근거 chunk와, 그 chunk가 인용한 참고문헌의 서지정보만 담는다.
      const paperIds = [...new Set(retrieval.contexts.map((c) => c.paperId))];
      const papers = await Promise.all(paperIds.map((id) => globalPaperCache.getPaper(id)));
      const referencesByPaper = new Map<string, Record<string, ReferenceItem>>(
        paperIds.map((id, i): [string, Record<string, ReferenceItem>] => [
          id,
          papers[i]?.references ?? {},
        ])
      );
      // turn은 요청이 실제로 나간 뒤에만 소모한다(주소 미설정 등으로 못 보낸 질문이 순번을 쓰지 않도록).
      const requestTurn = turn + 1;
      const chatPayload = buildChatPayload({
        conversationId,
        question: trimmedPrompt,
        turn: requestTurn,
        contexts: retrieval.contexts,
        referencesByPaper,
      });

      if (target) {
        target.evidence = toEvidenceItems(
          retrieval.contexts,
          new Map<string, string | undefined>(
            trailNodes.map((node): [string, string | undefined] => [node.paperId, node.title])
          ),
          new Map<string, string>(
            chatPayload.evidence.map((e): [string, string] => [chunkKey(e), e.evidenceId])
          )
        );
      }

      // 5. 생성 서버 호출
      ragStatus = 'GENERATING';
      await sendChat({
        payload: chatPayload,
        callbacks: {
          onStatusChange: (status) => {
            ragStatus = status;
          },
          onRequestSent: () => {
            turn = requestTurn;
            const sent = messages.find((m) => m.id === botMsgId);
            if (sent) sent.evidenceSent = true;
          },
          onChunk: (chunk: string) => {
            // Svelte 5 반응형: 해당 메시지 content에 청크 실시간 누적
            const answer = messages.find((m) => m.id === botMsgId);
            if (answer) {
              answer.content += chunk;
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
        content: `새로운 탐색 세션이 시작되었습니다. 질문을 입력해주세요.\n${DISCLOSURE}`,
      },
    ];
    trailNodes = [];
    activePaperId = '';
    conversationId = crypto.randomUUID();
    turn = 0;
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