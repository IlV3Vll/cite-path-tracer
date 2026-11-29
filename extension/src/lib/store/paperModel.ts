import type { CitationItem, PaperSection } from "../hopper/arxiv/arxivParser";
import type {
  CachedCitation,
  CachedPaper,
  PaperChunk,
  ReferenceItem,
} from "../types";

/*
 * 파서 출력 → IndexedDB 저장 모델 변환. 순수 함수만 둔다(브라우저·IndexedDB 의존 없음).
 *
 * 이 파일의 런타임 import는 없다(타입 import만). Node 내장 테스트 러너(tests/)가 번들러 없이
 * 직접 불러올 수 있도록 하기 위한 제약이므로, 런타임 의존성을 추가할 때는 tests/ 실행 방식을 함께 확인할 것.
 */

/** 현재 파서 출력 모델 버전. 의미는 types/index.ts의 ParserVersion 주석 참고 */
export const PARSER_VERSION = 4;

/** 섹션의 문단을 RAG chunk로 변환한다. */
export function buildChunks(sections: PaperSection[]): PaperChunk[] {
  return sections.flatMap((sec) =>
    sec.paragraphs.map((para, paragraphIndex) => ({
      chunkId: para.chunkId,
      section: sec.heading || "Untitled Section",
      sectionId: sec.sectionId,
      paragraphIndex,
      text: para.text,
      // $state 프록시 배열이 IndexedDB(structured clone)로 새어 들어가지 않도록 복사한다
      referenceIds: [...para.referenceIds],
    }))
  );
}

/** 본문 인용을 저장 형태로 변환한다. targetRef는 references와 중복되므로 refKey만 남긴다. */
export function buildCitations(citations: CitationItem[]): CachedCitation[] {
  return citations.map((c) => ({
    refKey: c.refKey,
    anchorText: c.anchorText,
    contextSentence: c.contextSentence,
    sectionId: c.sectionId,
    sectionHeading: c.sectionHeading,
    chunkId: c.chunkId,
  }));
}

export interface BuildCachedPaperInput {
  paperId: string;
  arxivId?: string;
  doi?: string;
  openAlexId?: string;
  title?: string;
  sourceUrl: string;
  references?: Record<string, ReferenceItem>;
  sections?: PaperSection[];
  citations?: CitationItem[];
  now?: number;
}

export function buildCachedPaper(input: BuildCachedPaperInput): CachedPaper {
  const {
    paperId,
    arxivId,
    doi,
    openAlexId,
    title,
    sourceUrl,
    references = {},
    sections = [],
    citations = [],
    now = Date.now(),
  } = input;

  return {
    paperId,
    identifiers: {
      ...(arxivId ? { arxivId } : {}),
      ...(doi ? { doi } : {}),
      ...(openAlexId ? { openAlexId } : {}),
    },
    title: title || paperId,
    sourceUrl,
    parsedAt: now,
    lastVisitedAt: now,
    parserVersion: PARSER_VERSION,
    references,
    chunks: buildChunks(sections),
    citations: buildCitations(citations),
  };
}

// ----------------------------------------------------------------------
// 레거시(parserVersion 1) 레코드 정규화
// ----------------------------------------------------------------------

/** v2 이전에 저장된 chunk. chunkId가 `${sectionId}_p${idx}` 규칙이었으므로 거기서 복원한다. */
type StoredChunk = Pick<PaperChunk, "chunkId" | "section" | "text" | "embedding"> &
  Partial<Pick<PaperChunk, "sectionId" | "paragraphIndex" | "referenceIds">>;

export type StoredPaper = Omit<
  CachedPaper,
  "chunks" | "citations" | "parserVersion"
> & {
  chunks: StoredChunk[];
  citations?: CachedCitation[];
  parserVersion?: number;
};

const LEGACY_CHUNK_ID = /^(.*)_p(\d+)$/;

/**
 * IndexedDB에서 읽은 레코드를 현재 모델로 맞춘다.
 *
 * 레거시 레코드는 parserVersion 1로 표시된다. 이 경우 referenceIds([])와 citations([])는
 * "인용 없음"이 아니라 "정보 없음"이므로, 소비하는 쪽은 parserVersion으로 구분해야 한다.
 * 저장된 레코드는 수정하지 않고 읽을 때만 변환한다(재파싱되면 v2로 덮어써진다).
 */
export function normalizeCachedPaper(stored: StoredPaper): CachedPaper {
  return {
    ...stored,
    parserVersion: stored.parserVersion ?? 1,
    citations: stored.citations ?? [],
    chunks: stored.chunks.map((chunk) => {
      const legacy = chunk.chunkId.match(LEGACY_CHUNK_ID);

      return {
        ...chunk,
        sectionId: chunk.sectionId ?? legacy?.[1] ?? "",
        paragraphIndex: chunk.paragraphIndex ?? (legacy ? Number(legacy[2]) : 0),
        referenceIds: chunk.referenceIds ?? [],
      };
    }),
  };
}
