/** externalLink가 어디서 왔는지 */
export type LinkSource = "html" | "openalex";

/** OpenAlex 조회 상태 (UI 로딩 표시용, 조회 대상이 아닌 항목은 undefined) */
export type LinkStatus = "pending" | "resolved" | "unresolved";

/** OpenAlex에서 찾은 논문 링크 */
export interface ResolvedLink {
  externalLink: string;
  openAlexId: string;
  doi?: string;
}

/** 제목 기준 링크 조회 캐시 (논문 간 공유, IndexedDB "refLinks") */
export interface RefLinkRecord {
  key: string;
  /** null = 조회는 성공했지만 신뢰할 만한 매칭이 없음 */
  link: ResolvedLink | null;
  resolvedAt: number;
}

export interface ReferenceItem {
  /** 원본 논문 HTML에서 부여된 참고문헌 ID */
  id: string;

  authors: string[];
  title: string | null;
  publication: string | null;
  year: string | null;

  /** 참고문헌 표시용 번호 또는 레이블 */
  label: string;

  /** 원본 참고문헌 텍스트 */
  rawText: string;

  /** 실제 논문으로 이동할 URL */
  externalLink: string | null;
  linkSource?: LinkSource;
  linkStatus?: LinkStatus;

  /** 논문 식별자 */
  doi?: string;
  arxivId?: string;
  openAlexId?: string;
}

export interface PaperChunk {
  chunkId: string;
  section: string;
  text: string;

  /** RAG 검색용 임베딩 */
  embedding?: number[];
}

export interface CachedPaper {
  /** 내부 캐시의 고유 식별자 */
  paperId: string;

  /** 외부 논문 식별자 */
  identifiers: {
    arxivId?: string;
    doi?: string;
    openAlexId?: string;
  };

  title: string;
  sourceUrl: string;
  parsedAt: number;

  /** 해당 논문이 인용하는 문헌 */
  references: Record<string, ReferenceItem>;

  /** 본문 검색에 사용할 텍스트 단위 */
  chunks: PaperChunk[];
}


// 2. Trail 세션 저장소 (chrome.storage.local / Zustand: "trail_store")
export interface TrailNode {
  paperId: string;
  visitedAt: number;
  referredFrom?: string;       // 어떤 논문의 인용 링크를 타고 왔는지 (paperId)
}

export interface TrailSession {
  sessionId: string;
  title: string;               // 예: "Session 2026-11-07: Attention Survey"
  activePaperId: string;
  trailNodes: TrailNode[];     // [A, B, C] 순서 궤적
  messages: Array<{
    role: "user" | "assistant";
    content: string;
    referencedChunks?: string[];
  }>;
}