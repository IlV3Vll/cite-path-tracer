import type { CitationItem } from '../hopper/arxivParser';
import type { RagStatus } from './chatStore.svelte';

const BACKEND_URL = 'http://localhost:8000';

export interface SendRagQueryParams {
  query: string;
  paperId: string;
  citations: CitationItem[];
  onStatusChange?: (status: Exclude<RagStatus, 'IDLE'>) => void;
}

interface RagApiResponse {
  answer: string;
  [key: string]: unknown;
}

/**
 * 인용 맥락 RAG 질문을 전송하고 답변을 받아옵니다.
 * 백엔드 미연결 시 로컬 파싱 데이터 기반의 Mock 모드로 폴백 동작합니다.
 */
export async function sendRagQuery({
  query,
  paperId,
  citations,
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
        local_citations: citations?.slice(0, 5) || [], // 상위 인용 맥락 전달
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

    // 백엔드 미구동 시 개발용 Fallback 답변
    onStatusChange?.('GENERATING');
    await new Promise((resolve) => setTimeout(resolve, 600));

    const matchedCite = citations?.find(
      (c) =>
        (c.anchorText && query.includes(c.anchorText)) ||
        (c.citationKey && query.includes(c.citationKey))
    );

    if (matchedCite) {
      return `**[인용 분석 결과: ${matchedCite.anchorText}]**\n\n- **인용 섹션:** ${matchedCite.sectionHeading}\n- **본문 언급 맥락:** "${matchedCite.contextSentence}"\n\n본 논문은 해당 문헌의 방법론을 기반으로 로컬 캐시 모델을 확장하기 위해 인용하였습니다.`;
    }

    return `현재 논문(**${paperId}**)에서 총 ${citations?.length || 0}개의 인용 맥락을 확보했습니다. 궁금하신 참고문헌 번호(예: [1], [2])를 포함해 질문해보세요.`;
  }
}