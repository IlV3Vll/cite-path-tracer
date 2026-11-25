import { isHttpUrl, MAX_EVIDENCE_REFERENCES, type EvidenceItem, type EvidenceReference } from "../retrieval/evidence.ts";

/*
 * 대화 기록의 로컬 저장·복원(사이드패널을 닫았다 열어도 대화가 남도록).
 * 이 기기의 `chrome.storage.local`에만 저장하며 서버로 보내지 않는다(전송 범위·보존 정책 변경 없음).
 * 지금의 단일 Trail 모델을 그대로 저장하는 임시 형태이고, D-6의 `trails` 저장소(IndexedDB DB v4)가 구현되면 그쪽으로 옮긴다.
 *
 * 저장된 값은 신뢰하지 않는 입력이다: 모양이 틀리면 버려 화면이 깨지지 않게 한다.
 * 브라우저·Svelte에 의존하지 않는다(Node 테스트 러너가 그대로 불러올 수 있게 런타임 import 없음).
 */

export const SESSION_STORAGE_KEY = "citeTrailChatSession";
export const SESSION_VERSION = 1;
/** 저장하는 메시지 수 상한(오래된 것부터 버린다). 임시 값. */
export const MAX_STORED_MESSAGES = 200;
/** 저장 크기 상한(JSON 글자 수). chrome.storage.local 기본 한도(10 MB)보다 훨씬 작게 둔다. 임시 값. */
export const MAX_STORED_CHARS = 2_000_000;

export interface StoredMessage {
  id: string;
  role: "user" | "bot";
  content: string;
  evidence?: EvidenceItem[];
  evidenceSent?: boolean;
  noEvidence?: boolean;
  searchQueries?: string[];
  planFallback?: boolean;
  planFallbackReason?: string;
}

export interface StoredTrailNode {
  paperId: string;
  doi?: string;
  title?: string;
  url?: string;
  visitedAt: number;
  /** true이면 방문만 하고 아직 질문하지 않은 논문(trailMembership.ts). 없으면 확정이다. 기존 저장 기록은 모두 확정으로 읽힌다. */
  tentative?: true;
}

export interface StoredSession {
  version: typeof SESSION_VERSION;
  /** 서버 대화 키. 복원하면 서버에 이력이 남아 있는 동안 같은 대화가 이어진다. */
  conversationId: string;
  /** 근거 ID(`T{순번}E{번호}`) 순번. 복원 뒤에도 이어서 세어 이전 근거 ID와 겹치지 않게 한다. */
  turn: number;
  messages: StoredMessage[];
  trailNodes: StoredTrailNode[];
  savedAt: number;
}

/** 저장 위치를 감싼 경계. 테스트에서 가짜로 바꾼다. */
export interface SessionStorage {
  load(): Promise<unknown>;
  save(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

const isString = (v: unknown): v is string => typeof v === "string";
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 저장된 인용 문헌을 읽는다. 열 수 있는 링크는 http(s)만 남기고, 형식이 맞지 않는 항목은 버린다. */
function parseEvidenceReferences(value: unknown): EvidenceReference[] {
  if (!Array.isArray(value)) return [];
  const out: EvidenceReference[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isString(r.refKey) || !isString(r.title) || r.title.length === 0) continue;
    out.push({
      refKey: r.refKey,
      ...(isString(r.number) && /^\d{1,4}$/.test(r.number) ? { number: r.number } : {}),
      title: r.title.slice(0, 200),
      authors: Array.isArray(r.authors) ? r.authors.filter(isString).slice(0, 3) : [],
      ...(isString(r.year) ? { year: r.year.slice(0, 16) } : {}),
      ...(isHttpUrl(r.link) ? { link: r.link } : {}),
      ...(isString(r.arxivId) && /^\d{4}\.\d{4,5}$/.test(r.arxivId) ? { arxivId: r.arxivId } : {}),
    });
    if (out.length >= MAX_EVIDENCE_REFERENCES) break;
  }
  return out;
}

function parseEvidence(value: unknown): EvidenceItem | null {
  if (typeof value !== "object" || value === null) return null;
  const e = value as Record<string, unknown>;
  if (
    !isString(e.evidenceId) ||
    !isString(e.paperId) ||
    !isString(e.paperTitle) ||
    !isString(e.chunkId) ||
    !isString(e.preview) ||
    !isFiniteNumber(e.rank) ||
    !isFiniteNumber(e.score)
  ) {
    return null;
  }
  const references = parseEvidenceReferences(e.references);
  return {
    evidenceId: e.evidenceId,
    paperId: e.paperId,
    paperTitle: e.paperTitle,
    chunkId: e.chunkId,
    rank: e.rank,
    score: e.score,
    preview: e.preview,
    ...(isString(e.sectionHeading) ? { sectionHeading: e.sectionHeading } : {}),
    ...(e.source === "abstract" ? { source: "abstract" as const } : {}),
    ...(references.length > 0 ? { references } : {}),
  };
}

function parseMessage(value: unknown): StoredMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  if (!isString(m.id) || (m.role !== "user" && m.role !== "bot") || !isString(m.content)) return null;
  const evidence = Array.isArray(m.evidence)
    ? m.evidence.map(parseEvidence).filter((e): e is EvidenceItem => e !== null)
    : [];
  const queries = Array.isArray(m.searchQueries) ? m.searchQueries.filter(isString) : [];
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    ...(evidence.length > 0 ? { evidence } : {}),
    ...(m.evidenceSent === true ? { evidenceSent: true } : {}),
    ...(m.noEvidence === true ? { noEvidence: true } : {}),
    ...(queries.length > 0 ? { searchQueries: queries } : {}),
    ...(m.planFallback === true ? { planFallback: true } : {}),
    ...(isString(m.planFallbackReason) ? { planFallbackReason: m.planFallbackReason.slice(0, 200) } : {}),
  };
}

function parseTrailNode(value: unknown): StoredTrailNode | null {
  if (typeof value !== "object" || value === null) return null;
  const n = value as Record<string, unknown>;
  if (!isString(n.paperId) || !n.paperId || !isFiniteNumber(n.visitedAt)) return null;
  return {
    paperId: n.paperId,
    visitedAt: n.visitedAt,
    ...(isString(n.doi) ? { doi: n.doi } : {}),
    ...(isString(n.title) ? { title: n.title } : {}),
    ...(isString(n.url) ? { url: n.url } : {}),
    ...(n.tentative === true ? { tentative: true as const } : {}),
  };
}

/** 저장된 값을 검증해 복원 가능한 세션으로 바꾼다. 버전·모양이 맞지 않으면 null이다. 잘못된 메시지·근거는 하나씩 버린다. */
export function parseStoredSession(value: unknown): StoredSession | null {
  if (typeof value !== "object" || value === null) return null;
  const s = value as Record<string, unknown>;
  if (s.version !== SESSION_VERSION) return null;
  if (!isString(s.conversationId) || !s.conversationId) return null;
  if (!isFiniteNumber(s.turn) || !Number.isInteger(s.turn) || s.turn < 0) return null;
  if (!Array.isArray(s.messages) || !Array.isArray(s.trailNodes)) return null;

  const messages = s.messages.map(parseMessage).filter((m): m is StoredMessage => m !== null);
  const seen = new Set<string>();
  const unique = messages.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  return {
    version: SESSION_VERSION,
    conversationId: s.conversationId,
    turn: s.turn,
    messages: unique,
    trailNodes: s.trailNodes.map(parseTrailNode).filter((n): n is StoredTrailNode => n !== null),
    savedAt: isFiniteNumber(s.savedAt) ? s.savedAt : 0,
  };
}

export interface SnapshotInput {
  conversationId: string;
  turn: number;
  /** 화면의 메시지 전체(환영 메시지 포함). 순수 객체여야 한다(Svelte 프록시는 `$state.snapshot`으로 풀어서 넘긴다). */
  messages: readonly StoredMessage[];
  trailNodes: readonly StoredTrailNode[];
  /** 저장하지 않을 메시지 id. 생성 중인 답변(미완성)과 환영 메시지가 여기에 들어간다. */
  excludeIds?: ReadonlySet<string>;
  now: number;
}

export const WELCOME_MESSAGE_ID = "welcome";

/**
 * 저장할 세션을 만든다. 환영 메시지와 `excludeIds`는 뺀다. 저장할 것이 없으면(메시지도 Trail도 없음) null이다.
 * 메시지가 상한을 넘으면 오래된 것부터 버린다.
 */
export function buildSnapshot(input: SnapshotInput): StoredSession | null {
  const exclude = input.excludeIds ?? new Set<string>();
  let messages = input.messages.filter((m) => m.id !== WELCOME_MESSAGE_ID && !exclude.has(m.id));
  // 잠정 노드는 복원할 때 버려지므로 저장할 가치가 없다. 메시지도 확정 노드도 없으면 저장하지 않는다(저장된 대화는 지운다).
  if (messages.length === 0 && input.trailNodes.every((n) => n.tentative)) return null;
  if (messages.length > MAX_STORED_MESSAGES) messages = messages.slice(-MAX_STORED_MESSAGES);

  const make = (list: StoredMessage[]): StoredSession => ({
    version: SESSION_VERSION,
    conversationId: input.conversationId,
    turn: input.turn,
    messages: list,
    trailNodes: input.trailNodes.map((n) => ({ ...n })),
    savedAt: input.now,
  });
  let session = make(messages);
  while (messages.length > 1 && JSON.stringify(session).length > MAX_STORED_CHARS) {
    messages = messages.slice(Math.ceil(messages.length / 10));
    session = make(messages);
  }
  return session;
}

/** 확장 환경의 `chrome.storage.local` 저장소. 확장 밖(테스트, 일반 페이지)에서는 null이라 저장·복원을 건너뛴다. */
export function chromeSessionStorage(): SessionStorage | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  const area = chrome.storage.local;
  return {
    async load() {
      return (await area.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY];
    },
    async save(session) {
      await area.set({ [SESSION_STORAGE_KEY]: session });
    },
    async clear() {
      await area.remove(SESSION_STORAGE_KEY);
    },
  };
}
