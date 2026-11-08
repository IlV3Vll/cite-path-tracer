/**
 * OpenAlex REST API 클라이언트 (side panel / extension 페이지에서 실행)
 *
 * ⚠️ DOM 파서(주입 스크립트) 안에서 호출하지 말 것.
 *    - 주입 스크립트는 arxiv.org 페이지 컨텍스트에서 돌기 때문에 CORS/CSP 영향을 받는다.
 *    - manifest의 host_permissions에 "https://api.openalex.org/*" 를 추가해두면 가장 안전하다.
 *
 * 2026-02-13부터 API 키가 필요하다. (무료, https://openalex.org/settings/api)
 *   - 키 없음: 하루 $0.10  → 제목 검색 약 100회
 *   - 무료 키: 하루 $1    → 제목 검색 약 1,000회
 *   - 검색(search)은 1,000회당 $1, 단건 조회(ID/DOI)는 무료
 *
 * 키는 번들에 넣지 말고 chrome.storage.local["openAlexApiKey"]에 저장해서 읽는다.
 * (확장 프로그램 코드는 사용자에게 그대로 노출된다.)
 *   예) DevTools 콘솔: chrome.storage.local.set({ openAlexApiKey: "..." })
 */

export interface OpenAlexWork {
  /** "https://openalex.org/W123..." */
  id: string;
  /** "https://doi.org/10...." */
  doi: string | null;
  display_name: string | null;
  publication_year: number | null;
  primary_location?: { landing_page_url?: string | null } | null;
  open_access?: { oa_url?: string | null } | null;
}

/**
 * 더 시도해도 의미 없는 오류 (일일 한도 초과, 키 인증 실패 등).
 * 호출한 쪽은 남은 조회를 중단하고, 이 실패를 캐시하지 않아야 한다.
 */
export class OpenAlexFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAlexFatalError";
  }
}

const WORKS_URL = "https://api.openalex.org/works";
const SELECT_FIELDS =
  "id,doi,display_name,publication_year,primary_location,open_access";

const MAX_RETRIES = 2;
/** Retry-After가 이보다 길면 초당 제한이 아니라 일일 한도 소진으로 보고 포기한다. */
const MAX_WAIT_SECONDS = 10;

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

  // 헤더 대신 쿼리 파라미터로 보내면 CORS preflight가 생기지 않는다.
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
      // 초당 제한(대기 후 재시도 가능) vs 일일 한도 소진(포기)
      const retryAfter = Number(res.headers.get("Retry-After"));
      const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter
        : 2 ** attempt;

      if (attempt >= MAX_RETRIES || waitSeconds > MAX_WAIT_SECONDS) {
        throw new OpenAlexFatalError(
          "OpenAlex 요청 한도 초과 (일일 크레딧 소진이거나 요청이 너무 빠름)"
        );
      }

      await sleep(waitSeconds * 1000, signal);
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      // 키가 잘못됐거나, 이메일 인증이 끝나지 않은 키(key_not_activated)
      throw new OpenAlexFatalError(
        `OpenAlex 인증 실패 (${res.status}) - API 키를 확인하세요`
      );
    }

    throw new Error(`OpenAlex 응답 오류 (${res.status})`);
  }
}
