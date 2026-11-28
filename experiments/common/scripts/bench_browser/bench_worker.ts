/// <reference lib="webworker" />
// 제품 embedWorker.ts와 같은 처리(TransformersEmbedder 그대로)에 진단 메시지만 더한 측정용 Worker.
import { TransformersEmbedder } from "../../../../extension/src/lib/retrieval/transformersEmbedder.ts";
let embedder: TransformersEmbedder | null = null;
let queue: Promise<void> = Promise.resolve();
const scope = self as any;
async function handle(req: any) {
  try {
    if (req.type === "init") {
      embedder = new TransformersEmbedder(req.options);
      await embedder.warmup();
      const ex: any = await (embedder as any).extractor;
      return { id: req.id, ok: true, info: { tokenizerType: typeof ex.tokenizer, tokenizerNull: ex.tokenizer === null, keys: Object.keys(ex) } };
    }
    return { id: req.id, ok: true, vectors: await embedder!.embed(req.texts) };
  } catch (err: any) {
    return { id: req.id, ok: false, error: (err?.message ?? String(err)) + " | " + (err?.stack ?? "").split("\n").slice(0, 3).join(" / ") };
  }
}
scope.onmessage = (e: MessageEvent) => { queue = queue.then(async () => scope.postMessage(await handle(e.data))); };
