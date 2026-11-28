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

/*
 * 참고문헌 → 논문 링크 해석기.
 *
 *   1) prepareReferenceLinks()  : 네트워크 없이 즉시 종료
 *        - HTML에서 이미 얻은 DOI / arXiv ID로 링크 생성
 *        - 이전에 조회해 둔 결과(IndexedDB "refLinks")를 적용
 *        - 아직 모르는 항목만 job.pending 으로 반환
 *
 *   2) runResolveJob()          : OpenAlex 호출 (백그라운드로 실행)
 *        - 결과가 올 때마다 onUpdate 로 항목 하나씩 갱신
 *        - 끝나면 papers 캐시에도 링크를 반영
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const POSITIVE_TTL_MS = 30 * DAY_MS;
const NEGATIVE_TTL_MS = 7 * DAY_MS;

/*
 * 캐시 키 버전. 이전 버전 캐시는 무효화
 */
const CACHE_VERSION = "v2";

/*
 * 서지 정보만 있고 본문을 읽을 수 없는 사이트
 * 다른 링크가 있으면 후순위
 */
const METADATA_ONLY_HOSTS = [
  "cir.nii.ac.jp",
  "ci.nii.ac.jp",
  "dblp.org",
  "ui.adsabs.harvard.edu",
];

const CONCURRENCY = 3;
const MIN_TITLE_LENGTH = 8;
const MIN_SIMILARITY = 0.85;
/* 토큰 수가 이보다 적은 제목("Deep learning" 등)은 연도 포함 완전히 일치할 때만 허용 */
const SHORT_TITLE_TOKENS = 4;

export interface PendingLookup {
  cacheKey: string;
  title: string;
  year: string | null;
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
// 1단계: 로컬 처리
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
    ref.linkStatus = "unresolved";
  }
}

export async function prepareReferenceLinks(
  references: Record<string, ReferenceItem>
): Promise<ResolveJob> {
  const lookups = new Map<string, PendingLookup>();

  for (const [refKey, ref] of Object.entries(references)) {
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

    const isShort = normalized.split(" ").length < SHORT_TITLE_TOKENS;
    const cacheKey = isShort
      ? `${CACHE_VERSION}:t:${normalized}|${ref.year ?? ""}`
      : `${CACHE_VERSION}:t:${normalized}`;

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

function isReadableLanding(url: string | null | undefined): url is string {
  if (!url) return false;

  try {
    const host = new URL(url).hostname.toLowerCase();
    return !METADATA_ONLY_HOSTS.some(
      (blocked) => host === blocked || host.endsWith(`.${blocked}`)
    );
  } catch {
    return false;
  }
}

/*
 * 사용자가 클릭했을 때 본문 접속 가능한 링크 우선
 *
 *   1. open_access.oa_url      무료로 읽을 수 있는 URL (PDF/arXiv/저장소)
 *   2. DOI                     출판사 정식 페이지 (유료일 수 있어도 정식 주소)
 *   3. 랜딩 페이지             대표 위치 → 나머지 위치 순, 메타데이터 전용 사이트는 제외
 *   4. OpenAlex 페이지         위가 모두 없을 때의 최후 수단
 */
function toResolvedLink(work: OpenAlexWork): ResolvedLink {
  const doi = work.doi?.replace(/^https?:\/\/doi\.org\//i, "").toLowerCase();

  const landing = [
    work.primary_location?.landing_page_url,
    ...(work.locations ?? []).map((loc) => loc.landing_page_url),
  ].find(isReadableLanding);

  return {
    externalLink: work.open_access?.oa_url ?? work.doi ?? landing ?? work.id,
    openAlexId: work.id.replace(/^https?:\/\/openalex\.org\//i, ""),
    doi,
  };
}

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