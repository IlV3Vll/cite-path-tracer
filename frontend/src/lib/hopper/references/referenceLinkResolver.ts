import type {
  RefLinkRecord,
  ReferenceItem,
  ResolvedLink,
} from "../../types";
import {
  globalPaperCache,
  type ReferenceLinkPatch,
} from "../../store/globalPaperCache";
import {
  OpenAlexFatalError,
  searchWorksByTitle,
  type OpenAlexWork,
} from "./openAlexClient";

/**
 * 참고문헌 → 논문 링크 해석기.
 *
 * 두 단계로 나눠 쓴다.
 *
 *   1) prepareReferenceLinks()  : 네트워크 없이 즉시 끝남 (화면 표시 전에 await)
 *        - HTML에서 이미 얻은 DOI / arXiv ID로 링크 생성
 *        - 이전에 조회해 둔 결과(IndexedDB "refLinks")를 적용
 *        - 아직 모르는 항목만 job.pending 으로 반환
 *
 *   2) runResolveJob()          : OpenAlex 호출 (화면 표시 후 백그라운드로 실행)
 *        - 결과가 올 때마다 onUpdate 로 항목 하나씩 갱신
 *        - 끝나면 papers 캐시에도 링크를 반영
 *
 * 검색(search)은 유료 크레딧을 쓰므로 "정말 필요한 항목만, 한 번만" 호출하는 것이 핵심이다.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 찾은 링크는 오래 유지, 못 찾은 결과는 짧게 유지(OpenAlex 데이터가 좋아질 수 있음) */
const POSITIVE_TTL_MS = 30 * DAY_MS;
const NEGATIVE_TTL_MS = 7 * DAY_MS;

const CONCURRENCY = 3;
const MIN_TITLE_LENGTH = 8;
/** 제목 토큰 Jaccard 유사도 하한. 틀린 링크가 없는 것보다 나쁘므로 보수적으로. */
const MIN_SIMILARITY = 0.85;
/** 토큰 수가 이보다 적은 제목("Deep learning" 등)은 완전 일치 + 연도 일치만 허용 */
const SHORT_TITLE_TOKENS = 4;

export interface PendingLookup {
  cacheKey: string;
  title: string;
  year: string | null;
  /** 같은 제목을 가진 reference 키들 (중복 호출 방지) */
  refKeys: string[];
}

export interface ResolveJob {
  pending: PendingLookup[];
}

// ----------------------------------------------------------------------
// 제목 정규화 / 유사도
// ----------------------------------------------------------------------

function normalizeTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleSimilarity(a: string, b: string): number {
  const tokensA = new Set(a.split(" ").filter(Boolean));
  const tokensB = new Set(b.split(" ").filter(Boolean));

  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }

  return intersection / (tokensA.size + tokensB.size - intersection);
}

// ----------------------------------------------------------------------
// 1단계: 로컬에서 끝나는 처리
// ----------------------------------------------------------------------

function applyLink(ref: ReferenceItem, link: ResolvedLink | null): void {
  if (link) {
    Object.assign(ref, {
      externalLink: link.externalLink,
      linkSource: "openalex",
      linkStatus: "resolved",
      openAlexId: link.openAlexId,
      doi: ref.doi ?? link.doi,
    } satisfies ReferenceLinkPatch);
  } else {
    // 못 찾았으면 HTML에서 얻은 (일반) 링크가 있더라도 그대로 둔다.
    ref.linkStatus = "unresolved";
  }
}

/**
 * ⚠️ references 객체를 직접 수정한다. (Svelte 상태로 만들기 전, 일반 객체일 때 호출할 것)
 */
export async function prepareReferenceLinks(
  references: Record<string, ReferenceItem>
): Promise<ResolveJob> {
  const lookups = new Map<string, PendingLookup>();

  for (const [refKey, ref] of Object.entries(references)) {
    // DOI / arXiv ID를 알고 있으면 링크를 직접 만들 수 있다. API 호출 불필요.
    if (ref.doi || ref.arxivId) {
      if (!ref.externalLink || !/doi\.org|arxiv\.org/i.test(ref.externalLink)) {
        ref.externalLink = ref.doi
          ? `https://doi.org/${ref.doi}`
          : `https://arxiv.org/abs/${ref.arxivId}`;
        ref.linkSource = "html";
      }
      continue;
    }

    const normalized = ref.title ? normalizeTitle(ref.title) : "";
    if (normalized.length < MIN_TITLE_LENGTH) {
      continue;
    }

    // 짧은 제목은 연도까지 키에 넣어 서로 다른 논문이 섞이지 않게 한다.
    const isShort = normalized.split(" ").length < SHORT_TITLE_TOKENS;
    const cacheKey = isShort
      ? `t:${normalized}|${ref.year ?? ""}`
      : `t:${normalized}`;

    const existing = lookups.get(cacheKey);
    if (existing) {
      existing.refKeys.push(refKey);
    } else {
      lookups.set(cacheKey, {
        cacheKey,
        title: ref.title as string,
        year: ref.year,
        refKeys: [refKey],
      });
    }
  }

  let cached = new Map<string, RefLinkRecord>();
  try {
    cached = await globalPaperCache.getRefLinks([...lookups.keys()]);
  } catch (err) {
    console.warn("[linkResolver] refLinks 캐시 조회 실패:", err);
  }

  const now = Date.now();
  const pending: PendingLookup[] = [];

  for (const lookup of lookups.values()) {
    const record = cached.get(lookup.cacheKey);
    const ttl = record?.link ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;

    if (record && now - record.resolvedAt < ttl) {
      for (const refKey of lookup.refKeys) {
        applyLink(references[refKey], record.link);
      }
    } else {
      for (const refKey of lookup.refKeys) {
        references[refKey].linkStatus = "pending";
      }
      pending.push(lookup);
    }
  }

  return { pending };
}

// ----------------------------------------------------------------------
// 2단계: OpenAlex 호출
// ----------------------------------------------------------------------

function toResolvedLink(work: OpenAlexWork): ResolvedLink {
  const doi = work.doi?.replace(/^https?:\/\/doi\.org\//i, "").toLowerCase();

  return {
    // DOI > 출판처 랜딩 페이지 > OA 링크 > OpenAlex 페이지 순
    externalLink:
      work.doi ??
      work.primary_location?.landing_page_url ??
      work.open_access?.oa_url ??
      work.id,
    openAlexId: work.id.replace(/^https?:\/\/openalex\.org\//i, ""),
    doi,
  };
}

/**
 * 검색 결과 중 "같은 논문"이라고 확신할 수 있는 것만 고른다.
 * 오탐(엉뚱한 논문으로 연결)이 미탐(링크 없음)보다 훨씬 나쁘다.
 */
function pickBestMatch(
  lookup: PendingLookup,
  works: OpenAlexWork[]
): ResolvedLink | null {
  const target = normalizeTitle(lookup.title);
  const refYear = lookup.year ? Number(lookup.year) : null;

  let best: { work: OpenAlexWork; sim: number; yearDiff: number } | null = null;

  for (const work of works) {
    if (!work.display_name) continue;

    const sim = titleSimilarity(target, normalizeTitle(work.display_name));
    const yearDiff =
      refYear && work.publication_year
        ? Math.abs(refYear - work.publication_year)
        : 0;

    if (
      !best ||
      sim > best.sim ||
      (sim === best.sim && yearDiff < best.yearDiff)
    ) {
      best = { work, sim, yearDiff };
    }
  }

  if (!best || best.sim < MIN_SIMILARITY) {
    return null;
  }

  const isShort = target.split(" ").length < SHORT_TITLE_TOKENS;
  if (isShort && (best.sim < 1 || best.yearDiff > 1)) {
    return null;
  }

  return toResolvedLink(best.work);
}

async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;

  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        await worker(items[cursor++]);
      }
    }
  );

  await Promise.all(runners);
}

export async function runResolveJob(
  job: ResolveJob,
  options: {
    paperId: string;
    signal?: AbortSignal;
    onUpdate: (refKey: string, patch: ReferenceLinkPatch) => void;
  }
): Promise<void> {
  const { paperId, signal, onUpdate } = options;

  if (job.pending.length === 0) {
    return;
  }

  const patches: Record<string, ReferenceLinkPatch> = {};
  let stopped = false;

  const emit = (refKey: string, patch: ReferenceLinkPatch) => {
    patches[refKey] = patch;
    onUpdate(refKey, patch);
  };

  await runPool(job.pending, CONCURRENCY, async (lookup) => {
    if (stopped || signal?.aborted) return;

    let link: ResolvedLink | null;

    try {
      const works = await searchWorksByTitle(lookup.title, signal);
      link = pickBestMatch(lookup, works);
    } catch (err) {
      if (signal?.aborted) return;

      // 일시적 실패는 캐시하지 않는다. (다음 방문 때 다시 시도)
      if (err instanceof OpenAlexFatalError) {
        stopped = true;
        console.warn("[linkResolver] 조회 중단:", err.message);
      } else {
        console.warn("[linkResolver] 조회 실패:", lookup.title, err);
      }
      return;
    }

    globalPaperCache
      .putRefLink({ key: lookup.cacheKey, link, resolvedAt: Date.now() })
      .catch((err) => console.warn("[linkResolver] 캐시 저장 실패:", err));

    const patch: ReferenceLinkPatch = link
      ? {
          externalLink: link.externalLink,
          linkSource: "openalex",
          linkStatus: "resolved",
          openAlexId: link.openAlexId,
          ...(link.doi ? { doi: link.doi } : {}),
        }
      : { linkStatus: "unresolved" };

    for (const refKey of lookup.refKeys) {
      emit(refKey, patch);
    }
  });

  // 중단/실패로 끝내지 못한 항목은 "검색 중" 표시만 걷어낸다.
  for (const lookup of job.pending) {
    for (const refKey of lookup.refKeys) {
      if (!(refKey in patches)) {
        onUpdate(refKey, { linkStatus: "unresolved" });
      }
    }
  }

  try {
    await globalPaperCache.patchReferences(paperId, patches);
  } catch (err) {
    console.warn("[linkResolver] papers 캐시 반영 실패:", err);
  }
}
