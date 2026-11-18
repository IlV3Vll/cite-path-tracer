import type { ChatPayload } from './chatPayload';
import { consumeSse } from './sse';

export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'GENERATING';

export interface StreamCallbacks {
  onChunk: (chunk: string) => void;
  onStatusChange?: (status: RagStatus) => void;
  /** /v1/chat 요청이 서버에 도달해 HTTP 응답(401·5xx 포함)을 받은 뒤 호출한다(재시도 때 다시 호출될 수 있다). 주소 미설정, 세션 발급 실패, 네트워크·CORS 오류로 응답이 없으면 호출되지 않는다. */
  onRequestSent?: () => void;
}

// 서버 주소는 빌드 환경변수로 주입한다 (frontend/.env.example 참고).
// 확장 프로그램 페이지에서 이 주소로 요청하려면 서버가 CORS로 확장 출처를 허용해야 한다(server의 ALLOWED_ORIGINS).
function getApiBaseUrl(): string {
  const url = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) {
    throw new Error('서버 주소가 설정되지 않았습니다. frontend/.env.local에 VITE_API_BASE_URL을 지정하세요.');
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

async function issueSession(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/v1/session`, { method: 'POST' });
  if (!response.ok) {
    throw new Error(`세션 발급 실패 (${response.status}): ${response.statusText}`);
  }
  const { token } = await response.json();
  if (typeof token !== 'string' || !token) throw new Error('세션 발급 응답이 올바르지 않습니다.');
  await saveSession(baseUrl, token);
  return token;
}

async function postChat(
  baseUrl: string,
  token: string,
  payload: ChatPayload,
  onRequestSent?: () => void
): Promise<Response> {
  const response = await fetch(`${baseUrl}/v1/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  onRequestSent?.();
  return response;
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

  let token = (await loadSession(baseUrl)) ?? (await issueSession(baseUrl));
  let response = await postChat(baseUrl, token, payload, callbacks.onRequestSent);
  if (response.status === 401) {
    // 서버가 재시작되었거나 토큰이 지워진 경우. 새로 발급받아 한 번만 재시도한다(이전 대화는 이어지지 않는다).
    await clearSession();
    token = await issueSession(baseUrl);
    response = await postChat(baseUrl, token, payload, callbacks.onRequestSent);
  }

  if (!response.ok) {
    throw new Error(`서버 응답 에러 (${response.status}): ${response.statusText}`);
  }
  if (!response.body) {
    throw new Error('ReadableStream을 지원하지 않는 환경입니다.');
  }

  callbacks.onStatusChange?.('GENERATING');

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let accumulated = '';
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = consumeSse(buffer);
      buffer = rest;

      for (const event of events) {
        if (event.kind === 'chunk') {
          accumulated += event.text;
          callbacks.onChunk(event.text);
        } else if (event.kind === 'error') {
          throw new Error(event.message);
        } else {
          return accumulated;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return accumulated;
}
