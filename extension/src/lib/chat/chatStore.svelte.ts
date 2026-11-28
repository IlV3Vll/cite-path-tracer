import { describePlanFallback, requestPlan, sendChat } from './ragClient';
import { buildChatPayload } from './chatPayload';
import type { CitationItem, PaperSection } from '../hopper/arxiv/arxivParser';
import { globalPaperCache } from '../store/globalPaperCache';
import { buildCachedPaper } from '../store/paperModel';
import { PAPER_CACHE_TTL_DAYS, PAPER_CACHE_TTL_MS } from '../store/paperExpiry';
import { prefetchPaperEmbeddings, searchTrail, searchTrailByPlan } from '../retrieval/localSearch';
import { toEvidenceItems, type EvidenceItem } from '../retrieval/evidence';
import { chunkKey, type RetrievedContext } from '../retrieval/types';
import type { ReferenceItem } from '../types';
import { confirmedOnly, confirmNode, nodesAfterMerge, restartNodes, visitNode } from './trailMembership.ts';
import {
  chromeLegacySessionStorage,
  parseStoredSession,
  WELCOME_MESSAGE_ID,
  type StoredMessage,
  type StoredTrailNode,
} from './chatSession.ts';
import {
  buildTrailRecord,
  isEmptyTrail,
  TrailStore,
  trailRecordFromSession,
  type TrailRecord,
  type TrailSummary,
} from './trailStore.ts';
import { idbTrailBackend } from './idbTrailBackend';

export type RagStatus = 'IDLE' | 'PLANNING' | 'LOCAL_SEARCH' | 'GENERATING';

export interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  content: string;
  /** 로컬 검색으로 찾은 근거. 모델 답변과 구분해 표시한다. */
  evidence?: EvidenceItem[];
  /** 위 근거가 담긴 요청이 서버로 실제 나갔는지. 요청 전에 실패하면 false다. */
  evidenceSent?: boolean;
  /** 논문 근거 없이 일반 지식으로 답한 경우(서버가 검색이 필요 없다고 판단). 근거 인용이 없다. */
  noEvidence?: boolean;
  /** 서버 계획에 따라 로컬 검색에 쓴 검색어. 서버로 다시 보내지 않는다(근거 전송 범위는 그대로). */
  searchQueries?: string[];
  /** 검색 계획을 받지 못해 질문 그대로 검색했는지. */
  planFallback?: boolean;
  /** 계획을 받지 못한 이유(화면 표시용 문구). */
  planFallbackReason?: string;
}

export interface TrailNode {
  paperId: string;
  doi?: string;
  title?: string;
  url?: string;
  visitedAt: number;
  /** true이면 방문만 하고 아직 질문하지 않은 논문. 첫 질문이 확정한다(trailMembership.ts). */
  tentative?: true;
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

/** 이전 Trail로 옮긴 결과. 실패하면 이유를 돌려준다(Trail 메뉴가 안내한다). */
export type SwitchTrailResult =
  | { ok: true; /** 옮긴 Trail에 있지만 로컬 캐시가 없어 검색되지 않는 논문의 제목(없으면 ID). */ missingPapers: string[] }
  | { ok: false; reason: 'unavailable' | 'not-found' };

/** 기록 삭제 전에 보여 주는 대상. */
export interface ClearTrailsPreview {
  /** 지워질 Trail 수(질문이나 확정 논문이 있는 것만 센다). */
  count: number;
  /** 지금 Trail도 대상인지. 대상이면 대화가 비워지고 새로 시작한다. */
  includesCurrent: boolean;
}

export type ClearTrailsResult =
  | { ok: true; deleted: number; resetCurrent: boolean }
  | { ok: false; reason: 'unavailable' | 'failed' };

export interface TrailChatStore {
  readonly messages: ChatMessage[];
  readonly ragStatus: RagStatus;
  readonly trailNodes: TrailNode[];
  readonly activePaperId: string;
  registerPaper: (payload: PaperPayload) => Promise<void>;
  askQuestion: (userPrompt: string) => Promise<void>;
  resetTrail: () => void;
  /** 이전 Trail 목록(최근 갱신순, 지금 Trail 제외, 최대 8개). 저장소를 쓸 수 없으면 빈 목록이다. */
  listPreviousTrails: () => Promise<TrailSummary[]>;
  /**
   * 이전 Trail로 옮긴다(D-6): 그 Trail의 대화로 이어지고 지금 읽는 논문은 잠정 노드로 붙는다.
   * 지금 Trail에 질문이 있어도 옮길 수 있다. 지금 Trail은 이력에 남는다(생성 중이던 답변은 제외).
   */
  switchToTrail: (id: string) => Promise<SwitchTrailResult>;
  /** `since`(포함) 이후에 갱신된 Trail이 몇 개 지워지는지 미리 본다. */
  previewClearTrails: (since: number) => Promise<ClearTrailsPreview | null>;
  /**
   * `since`(포함) 이후에 갱신된 Trail을 지운다(0이면 전체). 지금 Trail이 대상이면 대화를 비우고 새로 시작한다.
   * 지우는 것은 로컬 Trail 기록(대화·Trail 논문 목록)뿐이다. 논문 캐시·임베딩(TTL로 관리)과 서버의 대화 이력은 그대로다.
   */
  clearTrails: (since: number) => Promise<ClearTrailsResult>;
}

/** 전송 범위 고지(docs/02 §2.9, D-13, D-14). 질문과 검색된 근거 문단이 서버로 전송된다. */
const DISCLOSURE =
  '※ 질문하면 먼저 질문 내용이 서버로 전송되어 검색 계획(검색어)을 만들고, 일반 개념 질문처럼 논문 근거가 필요 없으면 근거 없이 바로 답합니다. 근거가 필요하면 로컬에서 검색한 근거 문단(참고문헌 서지정보 포함)이 서버로 전송됩니다. 서버는 이 내용을 외부 LLM 제공자에 전달할 수 있고, 질문과 답변을 대화 이력으로 저장하며 근거 문단은 저장하지 않습니다.';

function createTrailChatStore(): TrailChatStore {
  let messages = $state<ChatMessage[]>([
    {
      id: WELCOME_MESSAGE_ID,
      role: 'bot',
      content: `탐색 세션이 시작되었습니다. 현재 읽고 있는 논문에 대해 질문해보세요.\n${DISCLOSURE}`,
    },
  ]);

  let ragStatus = $state<RagStatus>('IDLE');
  let trailNodes = $state<TrailNode[]>([]);
  let activePaperId = $state<string>('');

  // 서버 대화 키. Trail과 1:1이며 resetTrail에서 새로 만든다(KI-5). 근거 ID 순번(turn)도 대화마다 센다.
  let conversationId: string = crypto.randomUUID();
  let turn = 0;

  // ── 대화 기록의 로컬 저장·복원. 이 기기의 IndexedDB `trails` 스토어에만 저장하고 서버로 보내지 않는다(trailStore.ts).
  const trailStore = typeof indexedDB === 'undefined' ? null : new TrailStore(idbTrailBackend);
  /** 예전 단일 세션(chrome.storage.local). 첫 실행 때 Trail 저장소로 옮기는 데만 쓴다. */
  const legacyStorage = chromeLegacySessionStorage();
  /** 이 Trail을 처음 만든 시각. 복원하면 저장된 값을 이어받는다. */
  let trailCreatedAt = Date.now();
  /** 지금 생성 중인 봇 메시지. 미완성이라 저장하지 않는다. */
  const inFlight = new Set<string>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** 디바운스 중인 저장이 있는지(기록 삭제 전에 지금 상태를 먼저 저장하려고 쓴다). */
  let savePending = false;
  let restoreSettled = false;
  /** 복원이 끝나기 전에 사용자가 새 Trail을 시작하면 복원이 그 초기화를 덮어쓰지 않게 한다. */
  let skipRestore = false;
  /** 저장 요청을 만든 순서대로 실행한다(이전 Trail 저장과 새 Trail 시작 기록의 순서가 뒤바뀌지 않게). 한 건이 실패해도 다음 건은 실행한다. */
  let writeChain: Promise<void> = Promise.resolve();

  function enqueueWrite(task: () => Promise<void>): Promise<void> {
    writeChain = writeChain.then(task).catch((err) => {
      console.warn('[trailChatStore] Trail 저장 실패:', err);
    });
    return writeChain;
  }

  /** 지금 상태를 저장 레코드로 만든다. 반응형 상태를 이 시점의 순수 값으로 복사하므로 이후에 상태가 바뀌어도 영향이 없다. */
  function snapshotRecord(now: number): TrailRecord {
    return buildTrailRecord({
      conversationId,
      turn,
      messages: $state.snapshot(messages) as StoredMessage[],
      trailNodes: $state.snapshot(trailNodes) as StoredTrailNode[],
      excludeIds: inFlight,
      createdAt: trailCreatedAt,
      now,
    });
  }

  async function persistNow(): Promise<void> {
    clearTimeout(saveTimer);
    savePending = false;
    if (!trailStore) return;
    const record = snapshotRecord(Date.now());
    await enqueueWrite(() => trailStore.save(record));
  }

  function persistSoon(): void {
    if (!trailStore) return;
    clearTimeout(saveTimer);
    savePending = true;
    saveTimer = setTimeout(() => void persistNow(), 300);
  }

  /**
   * Trail 저장소가 비어 있을 때 한 번, 예전 단일 세션(chrome.storage.local)을 Trail 레코드로 옮긴다.
   * 저장에 성공한 뒤에만 예전 값을 지운다. 저장에 실패하면 예전 값을 그대로 두고 이번에는 메모리로만 복원한다.
   */
  async function migrateLegacySession(store: TrailStore): Promise<TrailRecord | null> {
    if (!legacyStorage) return null;
    const session = parseStoredSession(await legacyStorage.load());
    if (!session) return null;
    const record = trailRecordFromSession(session, Date.now());
    try {
      await store.save(record);
      await legacyStorage.clear();
    } catch (err) {
      console.warn('[trailChatStore] 예전 대화 기록을 Trail 저장소로 옮기지 못했습니다:', err);
    }
    return record;
  }

  /** 시작할 때 한 번 마지막 Trail을 불러온다. 그 사이 이미 쌓인 상태가 있으면 덮어쓰지 않는다. */
  const restored: Promise<void> = (async () => {
    if (!trailStore) return;
    try {
      let record = await trailStore.loadActive();
      if (!record && (await trailStore.isEmpty())) record = await migrateLegacySession(trailStore);
      if (!record || skipRestore || messages.length > 1 || trailNodes.length > 0) return;
      conversationId = record.id;
      trailCreatedAt = record.createdAt;
      turn = record.turn;
      messages = [messages[0], ...record.messages];
      // 저장된 노드는 확정된 것뿐이다. 질문 없이 닫힌 논문은 Trail에 되살리지 않는다(논문 캐시는 그대로 남아 있다).
      trailNodes = record.nodes;
    } catch (err) {
      console.warn('[trailChatStore] 대화 기록 복원 실패:', err);
    }
  })().finally(() => {
    restoreSettled = true;
  });

  /**
   * 사이드패널을 연 뒤 한 번, 마지막 방문 뒤 TTL이 지난 논문 캐시와 그 임베딩을 지운다(paperExpiry.ts).
   * 지금 Trail에 있는 논문과 읽는 중인 논문은 지우지 않는다. 시작 직후의 논문 파싱·임베딩과 경쟁하지 않도록 늦춰서 실행한다.
   * 실패해도 캐시가 남을 뿐이므로 경고만 남긴다.
   */
  const EXPIRY_DELAY_MS = 5000;
  void restored.then(() => {
    setTimeout(async () => {
      try {
        const protectedIds = new Set<string>(trailNodes.map((node) => node.paperId));
        if (activePaperId) protectedIds.add(activePaperId);
        const removed = await globalPaperCache.removeExpiredPapers({
          now: Date.now(),
          ttlMs: PAPER_CACHE_TTL_MS,
          protectedIds,
        });
        if (removed.papers > 0) {
          console.info(`[trailChatStore] 만료된 논문 캐시 ${removed.papers}편(임베딩 ${removed.embeddings}개)을 지웠습니다.`);
        }
      } catch (err) {
        console.warn('[trailChatStore] 논문 캐시 만료 정리 실패:', err);
      }
    }, EXPIRY_DELAY_MS);
  });

  /**
   * 새 논문 탭 진입 시 호출:
   * 대화 기록을 초기화하지 않고, 전역 IndexedDB 캐시 등록 및 Trail 궤적 갱신
   */
  async function registerPaper(payload: PaperPayload): Promise<void> {
    const { paperId, doi, title, sourceUrl } = payload;

    if (!paperId) return;
    if (!restoreSettled) await restored;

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

    // 2-1. 질문 전에 chunk 임베딩을 미리 계산(백그라운드, 실패해도 질문 시 다시 계산)
    prefetchPaperEmbeddings(paperId).catch((err) => {
      console.warn('[trailChatStore] 임베딩 사전 계산 실패(질문 시 다시 시도):', err);
    });

    // 3. Trail 궤적 갱신: 방문한 논문은 잠정으로 들어가고, 첫 질문이 확정한다(trailMembership.ts).
    //    논문 캐시와 임베딩은 위에서 이미 저장했으므로 잠정 노드가 빠져도 데이터는 남는다.
    // 등록이 겹쳐 그 사이 다른 논문이 활성화됐다면(await 중 탭 전환) 이 등록은 낡은 것이라 Trail을 건드리지 않는다.
    if (activePaperId !== paperId) return;
    const visit = visitNode(trailNodes, paperId, () => ({
      paperId,
      doi,
      title,
      url: sourceUrl,
      visitedAt: Date.now(),
    }));
    const membershipChanged =
      visit.added !== null || visit.nodes.length !== trailNodes.length;
    if (membershipChanged) {
      trailNodes = visit.nodes;
      persistSoon();
    }
  }

  /**
   * 질문 처리: 서버에 질문만 보내 검색 계획 수령(/v1/plan) → (검색이 필요하면) 계획대로 Trail 범위 로컬 검색
   * → 근거 payload 구성(D-13) → 생성 서버(/v1/chat) 스트리밍 답변.
   * - 계획이 근거 불필요(no_retrieval)면 같은 스트림으로 직접 답변을 받고 끝낸다(근거 전송 없음).
   * - 계획을 받지 못하면(시간 초과, 오류, 해석 불가) 기존 방식(질문 그대로 top-5)으로 검색한다.
   * 로컬 검색에 실패하거나 근거가 없으면 /v1/chat을 호출하지 않는다.
   */
  async function askQuestion(userPrompt: string): Promise<void> {
    const trimmedPrompt = userPrompt.trim();
    if (!trimmedPrompt || ragStatus !== 'IDLE') return;
    if (!restoreSettled) await restored;

    // 첫 질문이 지금 읽는 논문을 Trail에 확정한다. 이후 검색 범위(trailNodes)에 계속 포함된다.
    const confirmation = confirmNode(trailNodes, activePaperId);
    if (confirmation.newlyConfirmed) {
      trailNodes = confirmation.nodes;
      if (trailNodes.length > 1) {
        messages.push({
          id: `sys_${Date.now()}`,
          role: 'bot',
          content: `이 논문(${confirmation.newlyConfirmed.title || confirmation.newlyConfirmed.paperId})이 Trail에 추가되었습니다.`,
        });
      }
    }

    // 이 질문이 시작된 대화. 처리 중에 "New Trail"로 대화가 바뀌면 이 질문의 상태·순번 갱신이 새 대화를 건드리지 않게 한다.
    const startedIn = conversationId;
    const stillCurrent = () => conversationId === startedIn;
    const setStatus = (status: RagStatus) => {
      if (stillCurrent()) ragStatus = status;
    };

    // 서버가 이 대화의 이력을 이미 갖고 있어야 하는 질문인지(이전 질문이 있었는지). 서버가 이력을 잃었는지 알릴 때 쓴다.
    const hadHistory = messages.some((m) => m.role === 'user');
    const userMsgId = `user_${Date.now()}`;
    let resetNoted = false;
    const noteServerHistoryLost = () => {
      if (!hadHistory || resetNoted) return;
      resetNoted = true;
      const note: ChatMessage = {
        id: `sys_reset_${Date.now()}`,
        role: 'bot',
        content:
          '서버가 재시작되어 이전 대화 내용이 서버에서 사라졌습니다. 화면에는 이전 대화가 남아 있지만, 이후 답변은 이전 질문과 답변을 기억하지 못합니다.',
      };
      const at = messages.findIndex((m) => m.id === userMsgId);
      if (at >= 0) messages.splice(at, 0, note);
      else messages.push(note);
    };

    // 1. 사용자 메시지 추가
    messages.push({
      id: userMsgId,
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
    inFlight.add(botMsgId);
    persistSoon();

    try {
      // 3. 검색 계획: 질문만 서버로 보낸다. 근거·논문 정보는 보내지 않는다.
      setStatus('PLANNING');
      const outcome = await requestPlan({
        conversationId,
        question: trimmedPrompt,
        callbacks: {
          onSessionReset: noteServerHistoryLost,
          onStatusChange: setStatus,
          onChunk: (chunk: string) => {
            const answer = messages.find((m) => m.id === botMsgId);
            if (answer) {
              answer.noEvidence = true;
              answer.content += chunk;
            }
          },
        },
      });

      if (outcome.kind === 'direct') {
        const answered = messages.find((m) => m.id === botMsgId);
        if (answered && !answered.content.trim()) answered.content = '답변이 비어 있습니다. 다시 질문해 주세요.';
        return;
      }

      // 4. 로컬 검색: Trail 범위의 chunk를 찾는다. 이 단계는 서버로 아무것도 보내지 않는다.
      setStatus('LOCAL_SEARCH');
      let contexts: RetrievedContext[];
      let searchQueries: string[] | undefined;
      try {
        if (outcome.kind === 'retrieve') {
          // 초록은 현재 읽는 논문부터 붙인다.
          const ids = trailNodes.map((node) => node.paperId);
          const ordered = activePaperId ? [activePaperId, ...ids.filter((id) => id !== activePaperId)] : ids;
          const result = await searchTrailByPlan(outcome.plan, ordered);
          contexts = result.contexts;
          searchQueries = outcome.plan.queries.map((q) => q.text);
        } else {
          const retrieval = await searchTrail(
            trimmedPrompt,
            trailNodes.map((node) => node.paperId)
          );
          contexts = retrieval.contexts;
        }
      } catch (searchError: any) {
        // 로컬 검색 실패 시 서버로 대신 질의하지 않는다(서버 폴백은 D-1에 따라 두지 않는다).
        console.error('[trailChatStore] 로컬 검색 실패:', searchError);
        const failed = messages.find((m) => m.id === botMsgId);
        if (failed) {
          failed.content =
            `로컬 검색에 실패했습니다: ${searchError?.message || searchError}\n` +
            '모델 파일이 없다면 extension/ 폴더에서 `npm run model:install -- <원본 디렉터리>` 실행 후 다시 빌드하세요.';
        }
        return;
      }
      const target = messages.find((m) => m.id === botMsgId);
      if (target) {
        if (searchQueries) target.searchQueries = searchQueries;
        if (outcome.kind === 'fallback') {
          target.planFallback = true;
          target.planFallbackReason = describePlanFallback(outcome);
        }
      }

      if (contexts.length === 0) {
        // 근거가 없으면 서버 호출도 하지 않는다(빈 근거로 답변을 생성하지 않는다).
        if (target) {
          target.content =
            '근거 부족: 현재 Trail에서 검색할 본문(chunk)을 찾지 못했습니다. 논문 페이지를 연 뒤 파싱이 끝나면 다시 질문해 주세요.';
        }
        return;
      }

      // 4. 근거 payload 구성(D-13): 근거 chunk와, 그 chunk가 인용한 참고문헌의 서지정보만 담는다.
      const paperIds = [...new Set(contexts.map((c) => c.paperId))];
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
        contexts,
        referencesByPaper,
      });

      if (target) {
        target.evidence = toEvidenceItems(
          contexts,
          new Map<string, string | undefined>(
            trailNodes.map((node): [string, string | undefined] => [node.paperId, node.title])
          ),
          new Map<string, string>(
            chatPayload.evidence.map((e): [string, string] => [chunkKey(e), e.evidenceId])
          ),
          referencesByPaper
        );
      }

      // 5. 생성 서버 호출
      setStatus('GENERATING');
      await sendChat({
        payload: chatPayload,
        callbacks: {
          onSessionReset: noteServerHistoryLost,
          onStatusChange: setStatus,
          onRequestSent: () => {
            if (stillCurrent()) turn = requestTurn;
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
      setStatus('IDLE');
      inFlight.delete(botMsgId);
      void persistNow();
    }
  }

  /** 이전 Trail 목록. 직전의 저장(예: 방금 누른 New Trail)이 끝난 뒤 읽는다. */
  async function listPreviousTrails(): Promise<TrailSummary[]> {
    if (!trailStore) return [];
    if (!restoreSettled) await restored;
    await writeChain;
    return trailStore.listPrevious({ excludeId: conversationId, limit: 8 });
  }

  /**
   * 이전 Trail로 옮긴다(D-6). 지금 Trail에 질문이 있어도 되고 답변을 생성하는 중이어도 된다("새로운 트레일 시작하기"와 같다).
   * 지금 Trail은 마지막 상태로 이력에 남고(질문·확정 논문이 없던 빈 Trail이면 지운다. 생성 중이던 답변은 저장하지 않는다),
   * 옮긴 Trail이 지금 Trail이 된다. 그 Trail의 서버 대화(conversationId)가 이어진다.
   */
  async function switchToTrail(id: string): Promise<SwitchTrailResult> {
    if (!trailStore) return { ok: false, reason: 'unavailable' };
    if (!restoreSettled) await restored;
    if (id === conversationId) return { ok: false, reason: 'not-found' };

    let record: TrailRecord | null;
    let missing: string[];
    try {
      record = await trailStore.load(id);
      if (!record) return { ok: false, reason: 'not-found' };
      missing = await globalPaperCache.findMissingPaperIds(record.nodes.map((n) => n.paperId));
    } catch (err) {
      console.warn('[trailChatStore] 이전 Trail을 불러오지 못했습니다:', err);
      return { ok: false, reason: 'not-found' };
    }
    // 불러오는 사이에 다른 Trail로 바뀌었다면(예: 그 사이 새 Trail 시작) 이 요청은 버린다.
    if (id === conversationId) return { ok: false, reason: 'not-found' };

    const now = Date.now();
    // 지금 Trail은 옮긴 Trail보다 1ms 이르게 저장한다(resetTrail과 같은 이유).
    const previous = snapshotRecord(now - 1);
    const currentNode = ($state.snapshot(trailNodes) as TrailNode[]).find((n) => n.paperId === activePaperId);
    const missingTitles = record.nodes.filter((n) => missing.includes(n.paperId)).map((n) => n.title || n.paperId);
    const shown = missingTitles.slice(0, 3).join(', ') + (missingTitles.length > 3 ? ` 외 ${missingTitles.length - 3}편` : '');
    messages = [
      {
        id: WELCOME_MESSAGE_ID,
        role: 'bot',
        content:
          `이전 Trail로 옮겼습니다. 지금 읽는 논문은 질문하면 이 Trail에 추가됩니다.\n${DISCLOSURE}` +
          (missingTitles.length > 0
            ? `\n※ ${missingTitles.length}편(${shown})은 로컬 캐시 보관 기간(${PAPER_CACHE_TTL_DAYS}일)이 지나 지워져 검색되지 않습니다. 해당 논문 페이지를 다시 열면 검색됩니다.`
            : ''),
      },
      ...record.messages,
    ];
    trailNodes = nodesAfterMerge(record.nodes as TrailNode[], currentNode);
    conversationId = record.id;
    trailCreatedAt = record.createdAt;
    turn = record.turn;
    // 생성 중이던 답변은 이전 대화에 속한다. 끝나도 이 대화의 상태·turn을 건드리지 않는다(askQuestion의 stillCurrent).
    ragStatus = 'IDLE';
    inFlight.clear();
    skipRestore = true;
    clearTimeout(saveTimer);
    savePending = false;
    // 옮긴 Trail을 지금 Trail로 저장한다(갱신 시각이 가장 최근이 된다).
    const next = snapshotRecord(now);
    void enqueueWrite(() => trailStore.switchTo(previous, next));
    return { ok: true, missingPapers: missingTitles };
  }

  /**
   * 새 Trail의 화면·대화 상태로 바꾼다. 지금 읽는 논문은 새 Trail에도 남긴다(잠정). 비우면 논문 페이지가 다시 등록되지 않아
   * 다음 질문이 빈 Trail을 검색한다. 생성 중이던 답변은 이전 대화에 속하므로 끝나도 이 상태를 건드리지 않는다(askQuestion의 stillCurrent).
   * 저장은 호출한 쪽이 한다.
   */
  function startFreshState(now: number, notice: string): void {
    messages = [
      {
        id: WELCOME_MESSAGE_ID,
        role: 'bot',
        content: `${notice}\n${DISCLOSURE}`,
      },
    ];
    trailNodes = restartNodes($state.snapshot(trailNodes) as TrailNode[], activePaperId);
    conversationId = crypto.randomUUID();
    trailCreatedAt = now;
    turn = 0;
    ragStatus = 'IDLE';
    inFlight.clear();
    skipRestore = true;
    clearTimeout(saveTimer);
    savePending = false;
  }

  function resetTrail(): void {
    // 이전 Trail은 지우지 않고 마지막 상태로 저장해 이력에 남긴다(생성 중이던 답변은 제외). 질문·확정 논문이 없던 빈 Trail은 기록할 내용이 없어 지운다.
    // 이전 Trail 저장 시각은 새 Trail보다 1ms 이르게 둔다. 마지막으로 갱신된 레코드가 지금 Trail이라 같은 시각이면 어느 쪽인지 가려지지 않는다.
    const now = Date.now();
    const previous = trailStore ? snapshotRecord(now - 1) : null;
    startFreshState(now, '새로운 탐색 세션이 시작되었습니다. 질문을 입력해주세요.');
    if (trailStore && previous) {
      // 새 Trail도 빈 레코드로 저장한다. 이게 없으면 패널을 다시 열 때 이전 Trail이 되살아난다.
      const fresh = snapshotRecord(now);
      void enqueueWrite(() => trailStore.switchTo(previous, fresh));
    }
  }

  /** 기록 삭제 전에 지금 상태를 저장소에 반영한다(디바운스 중인 저장과 쓰기 대기열을 비운다). */
  async function settleSaves(): Promise<void> {
    if (!restoreSettled) await restored;
    if (savePending) await persistNow();
    await writeChain;
  }

  async function previewClearTrails(since: number): Promise<ClearTrailsPreview | null> {
    if (!trailStore) return null;
    await settleSaves();
    const [count, current] = await Promise.all([trailStore.countSince(since), trailStore.load(conversationId)]);
    return { count, includesCurrent: current !== null && current.updatedAt >= since && !isEmptyTrail(current) };
  }

  async function clearTrails(since: number): Promise<ClearTrailsResult> {
    if (!trailStore) return { ok: false, reason: 'unavailable' };
    await settleSaves();
    let deleted: number;
    let currentInRange: boolean;
    try {
      const [count, current] = await Promise.all([trailStore.countSince(since), trailStore.load(conversationId)]);
      currentInRange = current !== null && current.updatedAt >= since;
      await trailStore.deleteSince(since);
      deleted = count;
    } catch (err) {
      console.warn('[trailChatStore] 기록 삭제 실패:', err);
      return { ok: false, reason: 'failed' };
    }
    if (!currentInRange) return { ok: true, deleted, resetCurrent: false };

    // 지금 Trail의 레코드도 지워졌다. 내용이 있으면 대화를 비우고 새로 시작한다(화면에 남은 대화가 저장소에는 없는 상태를 막는다).
    // 내용이 없으면 화면은 그대로 두되, 빈 레코드를 다시 저장한다. 이게 없으면 패널을 다시 열 때 더 오래된 Trail이 지금 Trail로 되살아난다.
    const now = Date.now();
    const hasContent =
      messages.some((m) => m.role === 'user') || ($state.snapshot(trailNodes) as TrailNode[]).some((n) => !n.tentative);
    if (hasContent) startFreshState(now, '기록을 삭제했습니다. 새로운 탐색 세션이 시작되었습니다. 질문을 입력해주세요.');
    skipRestore = true;
    const marker = snapshotRecord(now);
    void enqueueWrite(() => trailStore.save(marker));
    return { ok: true, deleted, resetCurrent: hasContent };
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
    listPreviousTrails,
    switchToTrail,
    previewClearTrails,
    clearTrails,
  };
}

export const trailChatStore = createTrailChatStore();