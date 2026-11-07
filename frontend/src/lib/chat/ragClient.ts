// frontend/src/lib/chat/ragClient.ts

import type { CitationItem } from '../hopper/arxivParser';
import type { RagStatus } from './chatStore.svelte';

const BACKEND_URL = 'http://localhost:8000';

export interface SendRagQueryParams {
  query: string;
  paperId: string;
  trailPaperIds?: string[];     // ← 이 줄 추가
  citations?: CitationItem[];   // ← 선택 속성(? 붙임)으로 변경
  onStatusChange?: (status: Exclude<RagStatus, 'IDLE'>) => void;
}

interface RagApiResponse {
  answer: string;
  [key: string]: unknown;
}

export async function sendRagQuery({
  query,
  paperId,
  trailPaperIds = [],           // ← 기본값 지정
  citations = [],               // ← 기본값 지정
  onStatusChange,
}: SendRagQueryParams): Promise<string> {
  try {
    // 1단계: 로컬 Trail 검색 단계 알림
    onStatusChange?.('LOCAL_SEARCH');
    await new Promise((resolve) => setTimeout(resolve, 400));

    // 2단계: 백엔드 서버(Kùzu / DuckDB) 호출
    onStatusChange?.('FALLBACK');

    const response = await fetch(`${BACKEND_URL}/api/rag/explain-citation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        paper_id: paperId,
        trail_paper_ids: trailPaperIds,          // ← 백엔드로 trail 논문 ID 목록 전달
        local_citations: citations.slice(0, 5),
      }),
    });

    if (!response.ok) {
      throw new Error(`서버 응답 오류: ${response.status}`);
    }

    onStatusChange?.('GENERATING');
    const data: RagApiResponse = await response.json();
    return data.answer;
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.warn('[ragClient] 백엔드 연결 불가, Mock RAG 모드로 동작합니다:', errorMsg);

    onStatusChange?.('GENERATING');
    await new Promise((resolve) => setTimeout(resolve, 600));

    const matchedCite = citations.find(
      (c) =>
        (c.anchorText && query.includes(c.anchorText)) ||
        (c.citationKey && query.includes(c.citationKey))
    );

    if (matchedCite) {
      return `**[인용 분석 결과: ${matchedCite.anchorText}]**\n\n- **인용 섹션:** ${matchedCite.sectionHeading}\n- **본문 언급 맥락:** "${matchedCite.contextSentence}"\n\n본 논문은 해당 문헌의 방법론을 기반으로 로컬 캐시 모델을 확장하기 위해 인용하였습니다.`;
    }

    const trailCount = trailPaperIds.length > 0 ? ` (누적 Trail: ${trailPaperIds.length}편)` : '';
    return `현재 논문(**${paperId}**)${trailCount}에서 총 ${citations.length}개의 인용 맥락을 확보했습니다. 궁금하신 참고문헌 번호(예: [1], [2])를 포함해 질문해보세요.`;
  }
}