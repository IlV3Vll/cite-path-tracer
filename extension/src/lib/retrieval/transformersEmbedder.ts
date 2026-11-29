import { pipeline, env } from "@huggingface/transformers";
import type { Embedder } from "./dense.ts";

/**
 * Transformers.js 기반 로컬 임베딩 어댑터.
 *
 * - 모델은 브라우저/Node 안에서 실행된다. chunk 본문은 밖으로 나가지 않는다(D-3 전송 경계 유지).
 * - `localModelPath`를 주면 원격 허브 접근을 끄고 그 아래 `<model>/`에서만 읽는다(D-12: 가중치는 확장에 포함).
 * - `wasmPaths`를 주면 ORT wasm을 그 경로에서 읽는다. 주지 않으면 Transformers.js 기본값(jsdelivr CDN)을
 *   쓰므로, 확장 프로그램에서는 반드시 지정해야 한다(외부 접속 금지, MV3 CSP).
 * - 이 파일은 `index.ts`에서 export하지 않는다. 무거운 의존성이 테스트·다른 모듈의 import에 딸려 들어오지 않게 하기 위해서다.
 */
export interface TransformersEmbedderOptions {
  /** 모델 ID (예: "Xenova/multilingual-e5-small"). 캐시 네임스페이스에도 쓰인다. */
  model: string;
  /** 양자화 형식. 기본 "q8" (onnx/model_quantized.onnx) */
  dtype?: "fp32" | "fp16" | "q8" | "int8" | "uint8" | "q4";
  /** 실행 백엔드. Node에서는 생략하면 onnxruntime-node(CPU), 브라우저에서는 wasm이 기본이다. */
  device?: "cpu" | "wasm" | "webgpu";
  /** 지정하면 원격 허브 접근을 끄고 이 경로(디렉터리 또는 URL) 아래 `<model>/` 에서만 읽는다. */
  localModelPath?: string;
  /** ORT wasm 실행 파일 위치(브라우저). 확장 프로그램 안의 URL이어야 한다. */
  wasmPaths?: { mjs: string; wasm: string };
  /** 한 번의 forward에 넣는 입력 수 상한. 메모리와 padding 낭비를 줄이기 위해 embed가 이 크기로 나눈다. */
  maxBatch?: number;
}

type FeatureExtractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean }
) => Promise<{ tolist(): number[][] }>;

export class TransformersEmbedder implements Embedder {
  readonly modelId: string;
  private readonly options: TransformersEmbedderOptions;
  private extractor: Promise<FeatureExtractor> | null = null;
  /** 모델 로드에 걸린 시간(ms). 로드 전에는 null. 측정용. */
  loadMs: number | null = null;

  constructor(options: TransformersEmbedderOptions) {
    this.options = options;
    this.modelId = `${options.model}|${options.dtype ?? "q8"}`;
  }

  private load(): Promise<FeatureExtractor> {
    if (!this.extractor) {
      const { model, dtype, device, localModelPath, wasmPaths } = this.options;
      if (localModelPath) {
        env.allowRemoteModels = false;
        env.allowLocalModels = true;
        env.localModelPath = localModelPath;
        // 확장에 포함된 파일을 Cache API에 다시 복사하지 않는다(118 MB 중복 저장 방지).
        env.useBrowserCache = false;
      }
      if (wasmPaths) {
        const wasmEnv = env.backends.onnx.wasm;
        if (!wasmEnv) throw new Error("onnxruntime-web의 wasm 설정을 찾을 수 없다(wasmPaths를 지정할 수 없음)");
        wasmEnv.wasmPaths = wasmPaths;
        // 기본값(true)은 wasm 실행 파일(.mjs)을 blob URL로 만들어 import한다. MV3 extension_pages CSP는
        // blob:을 script-src에 허용하지 않으므로 확장 안의 URL을 직접 import하게 한다.
        env.useWasmCache = false;
      }
      const started = performance.now();
      this.extractor = (
        pipeline("feature-extraction", model, {
          dtype: dtype ?? "q8",
          ...(device ? { device } : {}),
        }) as unknown as Promise<FeatureExtractor>
      ).then((extractor) => {
        this.loadMs = performance.now() - started;
        return extractor;
      });
    }
    return this.extractor;
  }

  /** 모델을 미리 로드한다. 로드 시간을 임베딩 시간과 분리해 측정할 때 쓴다. */
  async warmup(): Promise<void> {
    await this.load();
  }

  async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const maxBatch = this.options.maxBatch ?? 16;
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += maxBatch) {
      const output = await extractor(texts.slice(i, i + maxBatch), {
        pooling: "mean",
        normalize: true,
      });
      vectors.push(...output.tolist());
    }
    return vectors;
  }
}
