// src/ragClient.ts
export type RagStatus = 'IDLE' | 'LOCAL_SEARCH' | 'FALLBACK' | 'GENERATING';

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

// 로컬 개발 환경(8000) 또는 Cloudflare Tunnel URL 설정
const API_BASE_URL = 'https://omissions-kilometers-furniture-turbo.trycloudflare.com';

export async function sendRagQuery({
  payload,
  callbacks,
}: {
  payload: ChatRequestPayload;
  callbacks: StreamCallbacks;
}): Promise<string> {
  callbacks.onStatusChange?.('LOCAL_SEARCH');

  const response = await fetch(`${API_BASE_URL}/api/chat`, {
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