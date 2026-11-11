// src/ragClient.ts
export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'GENERATING';

export interface ChatRequestPayload {
  tabId: string;
  doi?: string | null;
  prompt: string;
  url?: string | null;
  title?: string | null;
}

export interface StreamCallbacks {
  onChunk: (chunk: string) => void;
  onGraphData?: (graphData: any[]) => void;
  onStatusChange?: (status: RagStatus) => void;
}

// 서버 주소는 빌드 환경변수로 주입한다 (frontend/.env.example 참고).
// 저장소에 개발 머신 의존 URL(터널 등)을 하드코딩하지 않는다.
// 확장 프로그램 페이지에서 이 주소로 요청하려면 서버의 CORS 허용 또는 manifest host_permissions가 필요하다(KI-4).
function getApiBaseUrl(): string {
  const url = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) {
    throw new Error('서버 주소가 설정되지 않았습니다. frontend/.env.local에 VITE_API_BASE_URL을 지정하세요.');
  }
  return url;
}

export async function sendRagQuery({
  payload,
  callbacks,
}: {
  payload: ChatRequestPayload;
  callbacks: StreamCallbacks;
}): Promise<string> {
  const apiBaseUrl = getApiBaseUrl();

  // 현재는 클라이언트 측 Trail 검색이 없어 "서버로 질문을 전송하는 중" 단계다.
  // 프론트엔드 Retriever가 생기면 이 상태가 실제 로컬 검색 단계가 된다.
  callbacks.onStatusChange?.('LOCAL_SEARCH');

  const response = await fetch(`${apiBaseUrl}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`서버 응답 에러 (${response.status}): ${response.statusText}`);
  }

  if (!response.body) {
    throw new Error('ReadableStream을 지원하지 않는 환경입니다.');
  }

  callbacks.onStatusChange?.('GENERATING');

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let accumulatedText = '';
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n\n');
      buffer = lines.pop() || ''; // 아직 완성되지 않은 청크는 버퍼에 보관

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;

        const jsonStr = trimmed.replace(/^data:\s*/, '');
        if (!jsonStr) continue;

        try {
          const parsed = JSON.parse(jsonStr);

          // 1) 텍스트 스트리밍 청크
          if (parsed.chunk) {
            accumulatedText += parsed.chunk;
            callbacks.onChunk(parsed.chunk);
          }

          // 2) LangGraph 경로 탐색 그래프 수신
          if (parsed.graph_data && callbacks.onGraphData) {
            callbacks.onGraphData(parsed.graph_data);
          }

          // 3) 생성 완료 신호
          if (parsed.done) {
            return accumulatedText;
          }
        } catch (jsonErr) {
          console.warn('[ragClient] SSE JSON 파싱 무시:', jsonStr, jsonErr);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return accumulatedText;
}