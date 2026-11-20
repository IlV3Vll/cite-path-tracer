import type { TransformersEmbedderOptions } from "./transformersEmbedder.ts";

/** 메인 스레드 → 임베딩 Worker */
export type EmbedWorkerRequest =
  | { id: number; type: "init"; options: TransformersEmbedderOptions }
  | { id: number; type: "embed"; texts: string[] };

/** 임베딩 Worker → 메인 스레드 */
export type EmbedWorkerResponse =
  | { id: number; ok: true; vectors?: number[][] }
  | { id: number; ok: false; error: string };
