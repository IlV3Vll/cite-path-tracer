/**
 * OpenAlex 429 이후의 호출 중단 기간(쿨다운).
 *
 * 한도(키 없음: 하루 약 100회 검색)가 찬 뒤에도 페이지를 열 때마다 같은 요청을 다시 보내면
 * 요청만 낭비되고 실패 항목은 캐시되지 않는다. 쿨다운 종료 시각을 chrome.storage.local에 저장해
 * 사이드패널을 닫았다 열어도 유지한다. 저장소를 쓸 수 없으면 메모리에만 둔다.
 */

export interface CooldownStore {
  get(key: string): Promise<number | undefined>;
  set(key: string, value: number): Promise<void>;
  remove(key: string): Promise<void>;
}

export const COOLDOWN_STORAGE_KEY = "openAlexCooldownUntil";
/** Retry-After가 없거나 짧을 때 쓰는 기본 쿨다운. 튜닝한 값이 아니다. */
export const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;
/** Retry-After가 이보다 길어도 이 값까지만 따른다. */
export const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function chromeLocalStore(): CooldownStore | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  const local = chrome.storage.local;
  return {
    async get(key) {
      const value = (await local.get(key))?.[key];
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    },
    async set(key, value) {
      await local.set({ [key]: value });
    },
    async remove(key) {
      await local.remove(key);
    },
  };
}

export class Cooldown {
  private memoryUntil = 0;
  private readonly store: () => CooldownStore | null;
  private readonly now: () => number;
  private readonly key: string;

  // 생성자 매개변수 프로퍼티는 Node의 타입 제거 모드(테스트 실행)에서 지원되지 않아 필드를 따로 둔다.
  constructor(
    store: () => CooldownStore | null = chromeLocalStore,
    now: () => number = Date.now,
    key: string = COOLDOWN_STORAGE_KEY
  ) {
    this.store = store;
    this.now = now;
    this.key = key;
  }

  /** 쿨다운이 끝나는 시각(ms). 쿨다운 중이 아니면 0. */
  async activeUntil(): Promise<number> {
    let until = this.memoryUntil;
    try {
      const stored = await this.store()?.get(this.key);
      if (stored !== undefined && stored > until) until = stored;
    } catch {
      /* 저장소를 읽지 못하면 메모리 값만 쓴다 */
    }
    return until > this.now() ? until : 0;
  }

  async start(durationMs: number): Promise<number> {
    const bounded = Math.min(Math.max(durationMs, 0), MAX_COOLDOWN_MS);
    const until = this.now() + bounded;
    this.memoryUntil = until;
    try {
      await this.store()?.set(this.key, until);
    } catch {
      /* 메모리 값은 유지된다 */
    }
    return until;
  }

  async clear(): Promise<void> {
    this.memoryUntil = 0;
    try {
      await this.store()?.remove(this.key);
    } catch {
      /* 무시 */
    }
  }
}

/** 429 응답에서 쿨다운 길이를 정한다. Retry-After(초)가 기본값보다 길면 그 값을, 아니면 기본값을 쓴다. */
export function cooldownDurationMs(retryAfterSeconds: number): number {
  const requested =
    Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 0;
  return Math.min(Math.max(requested, DEFAULT_COOLDOWN_MS), MAX_COOLDOWN_MS);
}
