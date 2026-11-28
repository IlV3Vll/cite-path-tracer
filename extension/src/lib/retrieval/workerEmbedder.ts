import type { Embedder } from "./dense.ts";
import type { EmbedWorkerRequest, EmbedWorkerResponse } from "./embedProtocol.ts";
import type { TransformersEmbedderOptions } from "./transformersEmbedder.ts";

/** 테스트에서 바꿔 끼울 수 있도록 Worker에서 쓰는 부분만 정의한다. */
export interface WorkerLike {
  postMessage(message: EmbedWorkerRequest): void;
  terminate(): void;
  addEventListener(type: "message", listener: (event: { data: EmbedWorkerResponse }) => void): void;
  addEventListener(type: "error", listener: (event: { message?: string }) => void): void;
}

export interface WorkerEmbedderOptions {
  options: TransformersEmbedderOptions;
  createWorker: () => WorkerLike;
  /** Worker를 쓸 수 없을 때(생성·초기화 실패) 쓰는 대체 임베더. 같은 스레드에서 실행되므로 UI가 멈출 수 있다. */
  createFallback: () => Promise<Embedder>;
}

interface Pending {
  resolve: (response: EmbedWorkerResponse) => void;
  reject: (error: Error) => void;
}

/**
 * Worker에서 임베딩을 계산하는 어댑터. 메인 스레드는 요청을 보내고 결과만 받는다.
 * 요청은 Worker 안에서 순서대로 처리되므로, 질의 임베딩은 진행 중인 chunk batch 하나만 기다린다.
 * Worker 초기화(생성, 모델 로드)가 실패하면 대체 임베더로 바꾸고 이후에는 다시 Worker를 시도하지 않는다.
 */
export class WorkerEmbedder implements Embedder {
  readonly modelId: string;
  private readonly config: WorkerEmbedderOptions;
  private worker: WorkerLike | null = null;
  private ready: Promise<void> | null = null;
  private fallback: Promise<Embedder> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** 현재 계산 위치. 측정·진단용. */
  mode: "worker" | "fallback" | "init" = "init";

  constructor(config: WorkerEmbedderOptions) {
    this.config = config;
    this.modelId = `${config.options.model}|${config.options.dtype ?? "q8"}`;
  }

  private request(message: DistributiveOmit<EmbedWorkerRequest, "id">): Promise<EmbedWorkerResponse> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error("임베딩 Worker가 없다"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...message, id } as EmbedWorkerRequest);
    });
  }

  private failAll(error: Error): void {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  private start(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        const worker = this.config.createWorker();
        this.worker = worker;
        worker.addEventListener("message", (event) => {
          const p = this.pending.get(event.data.id);
          if (!p) return;
          this.pending.delete(event.data.id);
          p.resolve(event.data);
        });
        worker.addEventListener("error", (event) => {
          this.failAll(new Error(`임베딩 Worker 오류: ${event.message ?? "알 수 없음"}`));
          // 초기화 이후의 오류면 다음 요청에서 Worker를 새로 만든다.
          worker.terminate();
          if (this.worker === worker) {
            this.worker = null;
            this.ready = null;
          }
        });
        const response = await this.request({ type: "init", options: this.config.options });
        if (!response.ok) throw new Error(response.error);
        this.mode = "worker";
      })().catch((err) => {
        this.worker?.terminate();
        this.worker = null;
        throw err;
      });
    }
    return this.ready;
  }

  private useFallback(reason: unknown): Promise<Embedder> {
    if (!this.fallback) {
      console.warn("[WorkerEmbedder] Worker를 쓸 수 없어 같은 스레드에서 임베딩한다:", reason);
      this.mode = "fallback";
      this.fallback = this.config.createFallback();
    }
    return this.fallback;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (this.fallback) return (await this.fallback).embed(texts);
    try {
      await this.start();
    } catch (err) {
      return (await this.useFallback(err)).embed(texts);
    }
    const response = await this.request({ type: "embed", texts });
    if (!response.ok) throw new Error(response.error);
    if (!response.vectors) throw new Error("임베딩 Worker가 벡터 없이 응답했다");
    return response.vectors;
  }
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
