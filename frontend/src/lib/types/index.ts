export interface ReferenceItem {
  id: string;
  authors: string[];
  title: string | null;
  publication: string | null;
  year: string | null;
  label: string;
  rawText: string;
  externalLink: string | null;
}

export interface CachedPaper {
  paperId: string;             // arXiv ID, DOI, 또는 URL 해시
  title: string;
  sourceUrl: string;
  parsedAt: number;
  chunks: Array<{
    chunkId: string;
    section: string;           // "Abstract", "Methodology" 등
    text: string;
    embedding?: number[];      // 온디바이스 생성 벡터 (Float32Array)
  }>;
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