import type { ChatPayload } from './chatPayload';
import { parsePlan, type QueryPlan } from './queryPlan.ts';
import { consumeSse, type ChatEvent } from './sse.ts';

export type RagStatus = 'IDLE' | 'PLANNING' | 'LOCAL_SEARCH' | 'GENERATING';

/**
 * 검색 계획을 기다리는 시간. 넘기면 기존 검색(질문 그대로 top-5)으로 대체한다. 임시 값이며 평가 스크립트의 지연 측정으로 조정한다.
 * 서버 제한 시간(`PLAN_TIMEOUT_SECONDS`, 기본 8초)보다 1.5초 이상 길게 둔다. CORS preflight와 터널 왕복이 여유를 쓰면
 * 서버가 보낸 오류 이벤트가 도착하기 전에 이 타이머가 먼저 끊어 사유가 `timeout`으로 보이기 때문이다(4초/3.5초 때의 가설).
 */
export const PLAN_TIMEOUT_MS = 10000;

export interface StreamCallbacks {
  onChunk: (chunk: string) => void;
  onStatusChange?: (status: RagStatus) => void;
  /** /v1/chat 요청이 서버에 도달해 HTTP 응답(401·5xx 포함)을 받은 뒤 호출한다(재시도 때 다시 호출될 수 있다). 주소 미설정, 세션 발급 실패, 네트워크·CORS 오류로 응답이 없으면 호출되지 않는다. */
  onRequestSent?: () => void;
  /** 서버가 토큰을 거절해(401) 세션을 새로 발급받은 뒤 호출한다. 서버 재시작 등으로 서버에 쌓인 대화 이력이 사라졌다는 뜻이다. */
  onSessionReset?: () => void;
}

// 서버 주소는 빌드 환경변수로 주입한다 (extension/.env.example 참고).
// 확장 프로그램 페이지에서 이 주소로 요청하려면 서버가 CORS로 확장 출처를 허용해야 한다(server의 ALLOWED_ORIGINS).
function getApiBaseUrl(): string {
  const url = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) {
    throw new Error('서버 주소가 설정되지 않았습니다. extension/.env.local에 VITE_API_BASE_URL을 지정하세요.');
  }
  return url;
}

// ── 익명 세션 토큰 (결정 D-5). 서버 주소별로 chrome.storage.local에 보관한다.
const SESSION_KEY = 'citeTrailSession';
let memorySession: { baseUrl: string; token: string } | null = null;

async function loadSession(baseUrl: string): Promise<string | null> {
  if (memorySession?.baseUrl === baseUrl) return memorySession.token;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const stored = (await chrome.storage.local.get(SESSION_KEY))[SESSION_KEY] as
        | { baseUrl?: unknown; token?: unknown }
        | undefined;
      if (stored?.baseUrl === baseUrl && typeof stored.token === 'string') {
        memorySession = { baseUrl, token: stored.token };
        return stored.token;
      }
    }
  } catch (err) {
    console.warn('[ragClient] 세션 토큰 읽기 실패:', err);
  }
  return null;
}

async function saveSession(baseUrl: string, token: string): Promise<void> {
  memorySession = { baseUrl, token };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [SESSION_KEY]: memorySession });
    }
  } catch (err) {
    console.warn('[ragClient] 세션 토큰 저장 실패:', err);
  }
}

async function clearSession(): Promise<void> {
  memorySession = null;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove(SESSION_KEY);
    }
  } catch {
    /* 무시: 다음 요청에서 새로 발급받는다 */
  }
}

async function issueSession(baseUrl: string, timeoutMs?: number): Promise<string> {
  const response = await fetch(`${baseUrl}/v1/session`, {
    method: 'POST',
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!response.ok) {
    throw new Error(`세션 발급 실패 (${response.status}): ${response.statusText}`);
  }
  const { token } = await response.json();
  if (typeof token !== 'string' || !token) throw new Error('세션 발급 응답이 올바르지 않습니다.');
  await saveSession(baseUrl, token);
  return token;
}

async function postJson(
  baseUrl: string,
  path: string,
  token: string,
  body: unknown,
  signal?: AbortSignal
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * 세션 토큰으로 POST한다. 401이면 서버가 재시작되었거나 토큰이 지워진 경우라 새로 발급받아 한 번만 재시도한다
 * (이전 대화는 이어지지 않는다). HTTP 응답을 받을 때마다 onResponse를 호출한다(재시도 때 다시 호출될 수 있다).
 *
 * 요청 시도마다 `newSignal()`로 새 중단 신호를 받는다. 호출 측이 시도마다 제한 시간을 새로 시작할 수 있게 하려는 것이며,
 * 세션 발급·재발급 시간은 어느 시도의 제한 시간에도 들어가지 않는다(대신 `sessionTimeoutMs`로 따로 제한한다).
 */
async function postWithSession(
  baseUrl: string,
  path: string,
  body: unknown,
  options: {
    newSignal?: () => AbortSignal;
    sessionTimeoutMs?: number;
    onResponse?: () => void;
    onSessionReset?: () => void;
  } = {}
): Promise<Response> {
  let token = (await loadSession(baseUrl)) ?? (await issueSession(baseUrl, options.sessionTimeoutMs));
  let response = await postJson(baseUrl, path, token, body, options.newSignal?.());
  options.onResponse?.();
  if (response.status === 401) {
    await clearSession();
    token = await issueSession(baseUrl, options.sessionTimeoutMs);
    options.onSessionReset?.();
    response = await postJson(baseUrl, path, token, body, options.newSignal?.());
    options.onResponse?.();
  }
  return response;
}

/** SSE 응답 본문을 이벤트 단위로 읽는다. */
async function* readEvents(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.ok) {
    throw new Error(`서버 응답 에러 (${response.status}): ${response.statusText}`);
  }
  if (!response.body) {
    throw new Error('ReadableStream을 지원하지 않는 환경입니다.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = consumeSse(buffer);
      buffer = rest;
      yield* events;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * 질문과 근거 chunk를 생성 서버로 보내고 SSE 답변을 읽는다 (계약: docs/02 §2.9).
 * 로컬 검색 단계(LOCAL_SEARCH)는 호출 측(chatStore)이 관리한다.
 */
export async function sendChat({
  payload,
  callbacks,
}: {
  payload: ChatPayload;
  callbacks: StreamCallbacks;
}): Promise<string> {
  const baseUrl = getApiBaseUrl();
  const response = await postWithSession(baseUrl, '/v1/chat', payload, {
    onResponse: callbacks.onRequestSent,
    onSessionReset: callbacks.onSessionReset,
  });
  if (!response.ok) {
    throw new Error(`서버 응답 에러 (${response.status}): ${response.statusText}`);
  }

  callbacks.onStatusChange?.('GENERATING');
  return consumeAnswer(response, callbacks.onChunk);
}

/** 답변 이벤트(chunk, done, error)를 소비해 전체 답변을 돌려준다. */
async function consumeAnswer(response: Response, onChunk: (chunk: string) => void): Promise<string> {
  let accumulated = '';
  for await (const event of readEvents(response)) {
    if (event.kind === 'chunk') {
      accumulated += event.text;
      onChunk(event.text);
    } else if (event.kind === 'error') {
      throw new Error(event.message);
    } else if (event.kind === 'done') {
      return accumulated;
    }
  }
  return accumulated;
}

export type PlanOutcome =
  /** 검색이 필요하다. 호출 측이 계획대로 로컬 검색한 뒤 `/v1/chat`을 호출한다. 서버 이력에는 아직 아무것도 기록되지 않았다. */
  | { kind: 'retrieve'; plan: QueryPlan }
  /** 근거가 필요 없는 질문. 같은 스트림으로 답변까지 받았다(서버가 질문·답변을 이력에 기록했다). */
  | { kind: 'direct'; plan: QueryPlan; answer: string }
  /** 계획을 얻지 못했다(주소 미설정, 네트워크·시간 초과, 서버 오류, 해석 불가). 호출 측이 기존 검색으로 대체한다. */
  | { kind: 'fallback'; reason: PlanFallbackReason; detail?: string };

/** 계획을 받지 못한 이유. 화면에 보여 줄 수 있도록 구분한다(콘솔을 열지 않아도 원인을 알 수 있게). */
export type PlanFallbackReason = 'timeout' | 'request-failed' | 'server-error' | 'invalid-or-missing-plan';

/** 계획 대체 사유를 화면용 한국어 문구로 바꾼다. 질문·검색어 본문은 담지 않는다. */
export function describePlanFallback(outcome: { reason: PlanFallbackReason; detail?: string }): string {
  const detail = outcome.detail ? ` (${outcome.detail})` : '';
  switch (outcome.reason) {
    case 'timeout':
      return '계획 응답이 제한 시간 안에 오지 않음';
    case 'request-failed':
      return `서버에 요청하지 못함${detail}`;
    case 'server-error':
      return '서버가 계획을 만들지 못함(서버 로그의 "plan failed" 확인)';
    case 'invalid-or-missing-plan':
      return '계획 응답을 해석하지 못함';
  }
}

/**
 * 질문만 서버로 보내 검색 계획을 받는다(`POST /v1/plan`, docs/02 §2.9). 근거·논문 정보는 보내지 않는다.
 * 계획을 받기까지만 시간 제한(`timeoutMs`)을 두고, 계획이 `no_retrieval`이면 이어지는 직접 답변은 제한 없이 스트리밍한다.
 * 제한 시간은 요청 시도마다 새로 시작한다. 서버 재시작 뒤 401로 세션을 다시 발급받는 시간은 제한 시간에 포함하지 않으므로,
 * 복구 뒤의 계획 요청도 온전한 제한 시간을 갖는다(세션 발급 자체는 같은 길이로 따로 제한한다).
 * 계획 단계의 실패는 던지지 않고 fallback으로 돌려준다. 직접 답변 도중의 오류만 던진다.
 */
export async function requestPlan({
  conversationId,
  question,
  callbacks,
  timeoutMs = PLAN_TIMEOUT_MS,
  baseUrl,
}: {
  conversationId: string;
  question: string;
  callbacks: Pick<StreamCallbacks, 'onChunk' | 'onStatusChange' | 'onSessionReset'>;
  timeoutMs?: number;
  /** 지정하지 않으면 빌드 환경변수(`VITE_API_BASE_URL`)를 쓴다. 테스트에서 주입한다. */
  baseUrl?: string;
}): Promise<PlanOutcome> {
  let controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const startAttempt = (): AbortSignal => {
    clearTimeout(timer);
    controller = new AbortController();
    timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    return controller.signal;
  };
  let plan: QueryPlan | null = null;
  let serverError: string | null = null;
  let events: AsyncGenerator<ChatEvent> | null = null;
  try {
    const response = await postWithSession(
      baseUrl ?? getApiBaseUrl(),
      '/v1/plan',
      { conversationId, question },
      { newSignal: startAttempt, sessionTimeoutMs: timeoutMs, onSessionReset: callbacks.onSessionReset }
    );
    events = readEvents(response);
    // for await + break는 제너레이터를 닫아 버리므로, 직접 답변을 이어 읽을 수 있게 next()로 읽는다.
    while (true) {
      const { done, value: event } = await events.next();
      if (done) break;
      if (event.kind === 'plan') {
        plan = parsePlan(event.plan);
        break;
      }
      if (event.kind === 'error') {
        serverError = event.message;
        break;
      }
      if (event.kind === 'done') break;
    }
    if (!plan) {
      await events.return(undefined);
      return serverError !== null
        ? { kind: 'fallback', reason: 'server-error' }
        : { kind: 'fallback', reason: 'invalid-or-missing-plan' };
    }
    if (plan.action === 'retrieve') {
      // 서버는 plan 뒤에 done만 보낸다. 남은 응답은 기다리지 않는다.
      await events.return(undefined);
      controller.abort();
      return { kind: 'retrieve', plan };
    }
  } catch (err) {
    const timeout = timedOut || (err as { name?: string })?.name === 'TimeoutError';
    const reason: PlanFallbackReason = timeout ? 'timeout' : 'request-failed';
    console.warn('[ragClient] 검색 계획을 받지 못해 기존 검색으로 대체합니다:', reason, err);
    // 서버 응답 오류("서버 응답 에러 (404)")와 네트워크 오류 메시지는 일반 문구라 사유에 덧붙여도 질문 내용이 새지 않는다.
    const detail = !timeout && err instanceof Error ? err.message.slice(0, 80) : undefined;
    return { kind: 'fallback', reason, ...(detail ? { detail } : {}) };
  } finally {
    clearTimeout(timer);
  }

  // no_retrieval: 시간 제한 없이 같은 스트림의 직접 답변을 읽는다.
  callbacks.onStatusChange?.('GENERATING');
  let answer = '';
  while (true) {
    const { done, value: event } = await events.next();
    if (done) break;
    if (event.kind === 'chunk') {
      answer += event.text;
      callbacks.onChunk(event.text);
    } else if (event.kind === 'error') {
      throw new Error(event.message);
    } else if (event.kind === 'done') {
      break;
    }
  }
  return { kind: 'direct', plan, answer };
}
