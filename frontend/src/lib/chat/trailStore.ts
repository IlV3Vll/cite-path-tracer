import {
  SESSION_VERSION,
  buildSnapshot,
  parseStoredSession,
  type StoredMessage,
  type StoredSession,
  type StoredTrailNode,
} from "./chatSession.ts";
import { confirmedOnly } from "./trailMembership.ts";

/*
 * Trail 저장소(D-6의 `trails` store). Trail 하나(대화 + 확정된 논문 노드)가 레코드 하나다.
 * 이 기기의 IndexedDB(`scholar_global_cache` DB v5의 `trails` 스토어)에만 저장하고 서버로 보내지 않는다(D-3: Trail 구조는 서버로 가지 않는다).
 *
 * - 레코드 id는 서버 대화 키(conversationId)와 같다(D-5: Trail과 1:1, UUID). D-8에 따라 `updatedAt`만 두고 동기화는 하지 않는다.
 * - 저장하는 노드는 확정된 것뿐이다. 잠정 노드는 질문 없이 닫으면 Trail에서 빠지므로(D-6) 저장하지 않는다.
 * - "New Trail"을 눌러도 이전 Trail 레코드는 지우지 않는다(이력). 마지막으로 갱신된 레코드가 지금 Trail이다.
 *   새 Trail은 비어 있어도 빈 레코드로 저장해 둔다. 그래야 새 Trail을 연 뒤 패널을 닫았다 열어도 이전 Trail이 되살아나지 않는다.
 * - 이력 목록(Trail 메뉴)·이전 Trail로 합치기·기간별 기록 삭제는 chatStore가 이 저장소를 써서 한다. 오래된 Trail 자동 삭제는 아직 없다.
 *
 * 브라우저·Svelte에 의존하지 않는다(Node 테스트 러너가 그대로 불러올 수 있게 런타임 import는 순수 모듈뿐이다).
 */

export const TRAIL_RECORD_VERSION = 1;

export interface TrailRecord {
  version: typeof TRAIL_RECORD_VERSION;
  /** 서버 대화 키와 같은 UUID. */
  id: string;
  createdAt: number;
  /** 마지막 저장 시각. 이 값이 가장 큰 레코드가 지금 Trail이다. */
  updatedAt: number;
  /** 근거 ID(`T{순번}E{번호}`) 순번. 복원 뒤에도 이어서 센다. */
  turn: number;
  messages: StoredMessage[];
  /** 확정된 노드만. */
  nodes: StoredTrailNode[];
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 메시지도 확정 노드도 없는 Trail(새로 시작했거나 아직 질문하지 않음). */
export function isEmptyTrail(record: Pick<TrailRecord, "messages" | "nodes">): boolean {
  return record.messages.length === 0 && record.nodes.length === 0;
}

export interface TrailRecordInput {
  conversationId: string;
  turn: number;
  /** 화면의 메시지 전체(환영 메시지 포함). 순수 객체여야 한다. */
  messages: readonly StoredMessage[];
  /** 잠정 노드가 섞여 있어도 된다(저장하지 않는다). */
  trailNodes: readonly StoredTrailNode[];
  /** 저장하지 않을 메시지 id(생성 중인 답변). */
  excludeIds?: ReadonlySet<string>;
  createdAt: number;
  now: number;
}

/**
 * 저장할 레코드를 만든다. 환영 메시지·생성 중 메시지·잠정 노드는 빼고, 메시지 수·크기 상한은 `buildSnapshot`과 같다.
 * 저장할 내용이 없어도 빈 레코드를 돌려준다.
 */
export function buildTrailRecord(input: TrailRecordInput): TrailRecord {
  const nodes = confirmedOnly(input.trailNodes);
  const snapshot = buildSnapshot({
    conversationId: input.conversationId,
    turn: input.turn,
    messages: input.messages,
    trailNodes: nodes,
    excludeIds: input.excludeIds,
    now: input.now,
  });
  return {
    version: TRAIL_RECORD_VERSION,
    id: input.conversationId,
    createdAt: input.createdAt,
    updatedAt: input.now,
    turn: snapshot?.turn ?? input.turn,
    messages: snapshot?.messages ?? [],
    nodes: snapshot?.trailNodes ?? [],
  };
}

/**
 * 저장된 값(신뢰하지 않는 입력)을 검증해 레코드로 바꾼다. 버전·모양이 맞지 않으면 null이다.
 * 메시지·근거·노드의 세부 검증은 이전 세션 저장과 같은 규칙을 쓴다. 잠정 노드가 있으면 버린다.
 */
export function parseTrailRecord(value: unknown): TrailRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (r.version !== TRAIL_RECORD_VERSION) return null;
  if (typeof r.id !== "string" || r.id.length === 0) return null;
  if (!isFiniteNumber(r.createdAt) || !isFiniteNumber(r.updatedAt)) return null;
  const session = parseStoredSession({
    version: SESSION_VERSION,
    conversationId: r.id,
    turn: r.turn,
    messages: r.messages,
    trailNodes: r.nodes,
    savedAt: r.updatedAt,
  });
  if (!session) return null;
  return {
    version: TRAIL_RECORD_VERSION,
    id: r.id,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    turn: session.turn,
    messages: session.messages,
    nodes: confirmedOnly(session.trailNodes),
  };
}

/**
 * 예전 단일 세션(`chrome.storage.local`의 `citeTrailChatSession`)을 레코드로 바꾼다(한 번 옮길 때 쓴다).
 * 시각은 세션이 가진 값 중 가장 이른 것을 생성 시각으로, 저장 시각을 갱신 시각으로 삼고, 없으면 `now`다.
 */
export function trailRecordFromSession(session: StoredSession, now: number): TrailRecord {
  const nodes = confirmedOnly(session.trailNodes);
  const times = [session.savedAt, ...nodes.map((n) => n.visitedAt)].filter((t) => isFiniteNumber(t) && t > 0);
  const updatedAt = session.savedAt > 0 ? session.savedAt : now;
  return {
    version: TRAIL_RECORD_VERSION,
    id: session.conversationId,
    createdAt: times.length > 0 ? Math.min(...times) : now,
    updatedAt,
    turn: session.turn,
    messages: session.messages,
    nodes,
  };
}

/** Trail 메뉴(이력 목록)에 보여 줄 요약. */
export interface TrailSummary {
  id: string;
  updatedAt: number;
  /** 첫 질문(공백을 하나로 줄이고 자른 것). 질문이 없으면 첫 논문 제목, 그것도 없으면 빈 문자열. */
  title: string;
  /** Trail에 확정된 논문 수. */
  paperCount: number;
  /** 첫 논문의 제목(없으면 ID). 논문이 없으면 빈 문자열. */
  firstPaper: string;
  questionCount: number;
}

export const SUMMARY_TITLE_CHARS = 80;

/** 이력 목록용 요약. */
export function summarizeTrail(record: TrailRecord): TrailSummary {
  const questions = record.messages.filter((m) => m.role === "user");
  const first = record.nodes[0];
  const firstPaper = first ? (first.title?.trim() || first.paperId) : "";
  const normalized = (questions[0]?.content ?? "").replace(/\s+/g, " ").trim();
  const title = normalized
    ? normalized.length > SUMMARY_TITLE_CHARS
      ? `${normalized.slice(0, SUMMARY_TITLE_CHARS)}…`
      : normalized
    : firstPaper;
  return {
    id: record.id,
    updatedAt: record.updatedAt,
    title,
    paperCount: record.nodes.length,
    firstPaper,
    questionCount: questions.length,
  };
}

/** 저장소 접근 계층. IndexedDB 구현(`idbTrailBackend.ts`)과 테스트용 메모리 구현이 있다. */
export interface TrailBackend {
  put(record: TrailRecord): Promise<void>;
  /** `updatedAt`이 큰 순으로 최대 `limit`건. 검증 전의 값이다. */
  latest(limit: number): Promise<unknown[]>;
  /** id로 한 건. 검증 전의 값이다. 없으면 undefined. */
  get(id: string): Promise<unknown | undefined>;
  delete(id: string): Promise<void>;
  /** `updatedAt`이 `since` 이상인 레코드(검증 전). `since`가 0이면 전부. */
  listSince(since: number): Promise<unknown[]>;
  /** `updatedAt`이 `since` 이상인 레코드를 지운다(`since`가 0이면 전부, 손상된 레코드 포함). 지운 건수를 돌려준다. */
  deleteSince(since: number): Promise<number>;
}

export class TrailStore {
  private readonly backend: TrailBackend;

  // Node의 타입 제거 실행(--experimental-strip-types)은 매개변수 프로퍼티(`private readonly x`)를 지원하지 않아 필드를 따로 선언한다.
  constructor(backend: TrailBackend) {
    this.backend = backend;
  }

  /** 레코드를 저장한다(같은 id면 덮어쓴다). 실패하면 오류를 던진다. */
  save(record: TrailRecord): Promise<void> {
    return this.backend.put(record);
  }

  /** 레코드 하나를 지운다. 없는 id면 아무 일도 없다. */
  remove(id: string): Promise<void> {
    return this.backend.delete(id);
  }

  /**
   * 지금 Trail을 바꾼다("New Trail"이면 `next`가 새 빈 레코드, 이전 Trail로 합치면 불러온 레코드).
   * 이전 Trail은 마지막 상태로 이력에 남기고, 비어 있었다면(질문도 확정 논문도 없음) 남길 내용이 없으므로 그 레코드를 지운다.
   * `next.updatedAt`이 `previous.updatedAt`보다 커야 `next`가 지금 Trail로 읽힌다.
   */
  async switchTo(previous: TrailRecord, next: TrailRecord): Promise<void> {
    if (previous.id === next.id) {
      await this.backend.put(next);
      return;
    }
    if (isEmptyTrail(previous)) await this.backend.delete(previous.id);
    else await this.backend.put(previous);
    await this.backend.put(next);
  }

  /** id로 한 레코드를 읽는다. 없거나 손상되었으면 null이다. */
  async load(id: string): Promise<TrailRecord | null> {
    const raw = await this.backend.get(id);
    return raw === undefined ? null : parseTrailRecord(raw);
  }

  /**
   * 이전 Trail 목록(Trail 메뉴): 최근 갱신순, 지금 Trail(`excludeId`)과 비어 있는 레코드와 손상된 레코드는 뺀다.
   * 빠지는 레코드를 감안해 조금 더 읽는다.
   */
  async listPrevious(options: { excludeId?: string; limit?: number } = {}): Promise<TrailSummary[]> {
    const limit = options.limit ?? 8;
    const raw = await this.backend.latest(limit + 4);
    return raw
      .map(parseTrailRecord)
      .filter((r): r is TrailRecord => r !== null && r.id !== options.excludeId && !isEmptyTrail(r))
      .slice(0, limit)
      .map(summarizeTrail);
  }

  /**
   * 지금 Trail(마지막으로 갱신된 레코드). 저장된 레코드가 없거나, 가장 최근 것이 손상되어 읽을 수 없으면 null이다.
   * 손상된 레코드는 지우지 않는다(다음 저장이 더 최근 시각으로 가려진다).
   */
  async loadActive(): Promise<TrailRecord | null> {
    const [raw] = await this.backend.latest(1);
    return raw === undefined ? null : parseTrailRecord(raw);
  }

  /** 저장된 레코드가 하나도 없는지(손상된 것도 있으면 false). 예전 세션을 옮길지 판단할 때 쓴다. */
  async isEmpty(): Promise<boolean> {
    return (await this.backend.latest(1)).length === 0;
  }

  /**
   * 기록 삭제의 대상 수: `since` 이후에 갱신된, 내용이 있는(질문이나 확정 논문이 있는) Trail의 수.
   * 빈 레코드(새로 시작만 한 Trail)와 손상된 레코드는 세지 않는다. 지울 때는 함께 지워진다.
   */
  async countSince(since: number): Promise<number> {
    const raw = await this.backend.listSince(since);
    return raw.map(parseTrailRecord).filter((r): r is TrailRecord => r !== null && !isEmptyTrail(r)).length;
  }

  /** `since` 이후에 갱신된 Trail을 모두 지운다(빈 레코드·손상된 레코드 포함). 지운 레코드 수를 돌려준다. */
  deleteSince(since: number): Promise<number> {
    return this.backend.deleteSince(since);
  }

  /** 최근 Trail 목록(이력). 손상된 레코드는 건너뛴다. */
  async list(limit = 50): Promise<TrailRecord[]> {
    const raw = await this.backend.latest(limit);
    return raw.map(parseTrailRecord).filter((r): r is TrailRecord => r !== null);
  }
}

/** 테스트와 IndexedDB가 없는 환경용 메모리 구현. IndexedDB처럼 저장·조회 때 값을 복제한다. */
export class MemoryTrailBackend implements TrailBackend {
  readonly records = new Map<string, TrailRecord>();

  async put(record: TrailRecord): Promise<void> {
    this.records.set(record.id, structuredClone(record));
  }

  async latest(limit: number): Promise<unknown[]> {
    return [...this.records.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((r) => structuredClone(r));
  }

  async get(id: string): Promise<unknown | undefined> {
    const record = this.records.get(id);
    return record === undefined ? undefined : structuredClone(record);
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }

  async listSince(since: number): Promise<unknown[]> {
    return [...this.records.values()].filter((r) => r.updatedAt >= since).map((r) => structuredClone(r));
  }

  async deleteSince(since: number): Promise<number> {
    let removed = 0;
    for (const [id, record] of [...this.records]) {
      if (record.updatedAt >= since) {
        this.records.delete(id);
        removed++;
      }
    }
    return removed;
  }
}
