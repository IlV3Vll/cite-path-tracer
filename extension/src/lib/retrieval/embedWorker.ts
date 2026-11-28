/// <reference lib="webworker" />
import type { EmbedWorkerRequest, EmbedWorkerResponse } from "./embedProtocol.ts";
import { TransformersEmbedder } from "./transformersEmbedder.ts";

/**
 * 임베딩 전용 Web Worker. 모델 로드와 추론(wasm)을 사이드패널 UI 스레드 밖에서 실행한다.
 * 같은 확장 출처(`'self'`)에서 로드되므로 MV3 CSP를 바꾸지 않는다. 입력 텍스트는 이 확장 안에서만 오간다(전송 경계 변화 없음).
 */
const scope = self as unknown as {
  postMessage(message: EmbedWorkerResponse): void;
  onmessage: ((event: MessageEvent<EmbedWorkerRequest>) => void) | null;
};

let embedder: TransformersEmbedder | null = null;
// 같은 ORT 세션에 추론이 겹쳐 실행되지 않도록 요청을 한 줄로 처리한다.
let queue: Promise<void> = Promise.resolve();

async function handle(request: EmbedWorkerRequest): Promise<EmbedWorkerResponse> {
  try {
    if (request.type === "init") {
      embedder = new TransformersEmbedder(request.options);
      await embedder.warmup();
      return { id: request.id, ok: true };
    }
    if (!embedder) throw new Error("임베딩 Worker가 초기화되지 않았다");
    return { id: request.id, ok: true, vectors: await embedder.embed(request.texts) };
  } catch (err) {
    return { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(async () => scope.postMessage(await handle(request)));
};
