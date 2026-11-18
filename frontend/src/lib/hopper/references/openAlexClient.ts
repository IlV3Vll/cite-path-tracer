/**
 * OpenAlex REST API 클라이언트
 *
 * 2026-02-13부터 API 키 필요 (무료, https://openalex.org/settings/api)
 *   - 키 없음: 하루 $0.10  → 제목 검색 약 100회
 *   - 무료 키: 하루 $1    → 제목 검색 약 1,000회
 *   - 검색(search)은 1,000회당 $1, 단건 조회(ID/DOI)는 무료
 *
 * 키는 번들에 넣지 말고 chrome.storage.local["openAlexApiKey"]에 저장해서 읽는 구조
 *   예) DevTools 콘솔: chrome.storage.local.set({ openAlexApiKey: "..." })
 */

import { Cooldown, cooldownDurationMs } from "./openAlexCooldown.ts";

export interface OpenAlexWork {
  id: string;
  doi: string | null;
  display_name: string | null;
  publication_year: number | null;
  primary_location?: { landing_page_url?: string | null } | null;
  locations?: Array<{ landing_page_url?: string | null }> | null;
  open_access?: { oa_url?: string | null } | null;
}

export class OpenAlexFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAlexFatalError";
  }
}

const WORKS_URL = "https://api.openalex.org/works";
const SELECT_FIELDS =
  "id,doi,display_name,publication_year,primary_location,locations,open_access";

const MAX_RETRIES = 2;
const MAX_WAIT_SECONDS = 10;

/** 429로 한도 초과가 확인되면 일정 시간 요청을 보내지 않는다(재시작해도 유지). */
export const openAlexCooldown = new Cooldown();

async function getApiKey(): Promise<string | undefined> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      return undefined;
    }

    const stored = await chrome.storage.local.get("openAlexApiKey");
    const key = stored?.openAlexApiKey;

    return typeof key === "string" && key.trim() ? key.trim() : undefined;
  } catch {
    return undefined;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);

    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

/**
 * 제목으로 논문을 검색한다. (상위 5건, 관련도순)
 * 반환된 후보가 실제로 같은 논문인지는 호출한 쪽에서 검증해야 한다.
 */
export async function searchWorksByTitle(
  title: string,
  signal?: AbortSignal
): Promise<OpenAlexWork[]> {
  const url = new URL(WORKS_URL);
  url.searchParams.set("search.title", title);
  url.searchParams.set("per_page", "5");
  url.searchParams.set("select", SELECT_FIELDS);

  const cooldownUntil = await openAlexCooldown.activeUntil();
  if (cooldownUntil) {
    const minutes = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 60_000));
    throw new OpenAlexFatalError(
      `OpenAlex 요청 한도 초과로 호출을 쉬는 중입니다 (약 ${minutes}분 후 재시도)`
    );
  }

  const apiKey = await getApiKey();
  if (apiKey) {
    url.searchParams.set("api_key", apiKey);
  }

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal,
    });

    if (res.ok) {
      const body = (await res.json()) as { results?: OpenAlexWork[] };
      return body.results ?? [];
    }

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter
        : 2 ** attempt;

      if (attempt >= MAX_RETRIES || waitSeconds > MAX_WAIT_SECONDS) {
        await openAlexCooldown.start(cooldownDurationMs(retryAfter));
        throw new OpenAlexFatalError(
          "OpenAlex 요청 한도 초과 (일일 크레딧 소진이거나 요청이 너무 빠름)"
        );
      }

      await sleep(waitSeconds * 1000, signal);
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      throw new OpenAlexFatalError(
        `OpenAlex 인증 실패 (${res.status}) - API 키를 확인하세요`
      );
    }

    throw new Error(`OpenAlex 응답 오류 (${res.status})`);
  }
}