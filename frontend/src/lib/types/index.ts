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
  /** 논문 내에서 유일한 chunk ID (문단 `${sectionId}_p${순번}`, 표 `${sectionId}_t${순번}`). 논문 간 유일성은 paperId와 함께 보장 */
  chunkId: string;
  section: string;

  /** 원본 HTML의 섹션 ID. chunkId의 접두부와 같다 */
  sectionId: string;
  /** 섹션 안에서 텍스트가 있는 `p.ltx_p`만 센 0-based 순번 */
  paragraphIndex: number;

  text: string;

  /**
   * 이 문단이 인용한 참고문헌의 키 (CachedPaper.references의 키).
   * 등장 순서대로, 중복 없이 기록한다.
   * parserVersion 1(레거시) 레코드에서는 항상 []이며, 이는 "인용 없음"이 아니라 "정보 없음"이다.
   */
  referenceIds: string[];

  /** RAG 검색용 임베딩 */
  embedding?: number[];
}

/** 본문 인용 한 건. 어떤 chunk의 어떤 문장이 어떤 참고문헌을 인용했는지를 보존한다. */
export interface CachedCitation {
  /** CachedPaper.references의 키. 참고문헌과 매칭되지 않으면 null */
  refKey: string | null;
  /** 본문에 표시된 인용 표기 (예: "[3]", "Vaswani et al., 2017") */
  anchorText: string;
  /** 인용이 포함된 문장 */
  contextSentence: string;
  /** 인용이 속한 섹션. 섹션 요소를 찾지 못하면 null */
  sectionId: string | null;
  sectionHeading: string;
  /** 인용이 속한 chunk(문단 또는 표). 목록·그림 캡션 등 chunk가 아닌 블록에 있으면 null */
  chunkId: string | null;
}

/**
 * 파서 출력 모델의 버전.
 *   1 (또는 없음): 레거시. chunk에 sectionId/paragraphIndex/referenceIds가 없고 citations가 저장되지 않음
 *   2: chunk.referenceIds, CachedPaper.citations 도입, paperId에서 arXiv 버전 접미사 제거
 *   3: 표(`figure.ltx_table`)를 chunk로 추가(chunkId `${sectionId}_t${순번}`). 2 이하 레코드에는 표 chunk가 없다
 *   4: 수식(`<math>`)을 alttext(LaTeX) 한 번만 텍스트에 넣는다(KI-14). 3 이하 레코드의 chunk 텍스트·인용 문장에는 렌더링 글자와 LaTeX가 함께 들어 있다
 */
export type ParserVersion = number;

export interface CachedPaper {
  /** 내부 캐시의 고유 식별자. arXiv 논문은 버전 접미사 없는 arXiv ID */
  paperId: string;

  /** 외부 논문 식별자 (IndexedDB 인덱스 대상) */
  identifiers: {
    arxivId?: string;
    doi?: string;
    openAlexId?: string;
  };

  title: string;
  sourceUrl: string;
  parsedAt: number;
  /**
   * 마지막으로 논문 페이지를 연(등록한) 시각. 캐시 만료(TTL) 기준이다. 참고문헌 링크 갱신 등 백그라운드 쓰기는 바꾸지 않는다.
   * 이 필드가 없는 기존 레코드는 parsedAt(방문마다 갱신되던 값)을 쓴다.
   */
  lastVisitedAt?: number;
  parserVersion: ParserVersion;

  /** 해당 논문이 인용하는 문헌 */
  references: Record<string, ReferenceItem>;

  /** 본문 검색에 사용할 텍스트 단위 */
  chunks: PaperChunk[];

  /** 본문 내 인용 위치·문맥 */
  citations: CachedCitation[];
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
