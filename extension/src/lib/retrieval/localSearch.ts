import type { TrailChunk } from "../store/globalPaperCache";
import { globalPaperCache } from "../store/globalPaperCache";
// ORT wasm은 확장에 포함해 배포한다(D-12). Transformers.js 기본값은 jsdelivr CDN이라 쓰지 않는다.
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { filterSearchableChunks } from "./chunkFilter.ts";
import { DenseRetriever, InMemoryEmbeddingStore, type EmbeddingStore } from "./dense.ts";
import { idbEmbeddingBackend } from "./idbEmbeddingBackend.ts";
import { EMBEDDING_CACHE_VERSION, PersistentEmbeddingStore } from "./persistentEmbeddingStore.ts";
import type { TransformersEmbedderOptions } from "./transformersEmbedder.ts";
import { WorkerEmbedder } from "./workerEmbedder.ts";
import type { RetrievalResult } from "./types.ts";
import {
  executePlan,
  selectAbstractContexts,
  type PlanSearchResult,
  type QueryPlan,
} from "../chat/queryPlan.ts";

/**
 * 모델 가중치의 위치: `extension/public/models/<LOCAL_EMBEDDING_MODEL>/` (저장소에 포함하지 않음).
 * `npm run model:install -- <원본 디렉터리>`로 해시를 확인하며 복사한다. 허브 구성은 docs/04 §10 D-12 참고.
 */
export const LOCAL_EMBEDDING_MODEL = "Xenova/multilingual-e5-small";

/**
 * 임베딩 모델 파일의 리비전. 영속화된 임베딩 캐시의 무효화 키에 들어간다.
 * `public/models/`의 가중치·설정 파일이 바뀌면(tools/install-model.mjs의 SHA-256 목록이 바뀌는 경우) 올린다.
 * 올리면 이전 벡터는 쓰이지 않고 논문을 열 때 다시 계산된다.
 */
export const LOCAL_EMBEDDING_REVISION = 1;

/** 기본 검색 후보 수. 튜닝한 값이 아니다. */
export const LOCAL_SEARCH_TOP_K = 5;

/**
 * 임베딩 batch 크기. 1로 둔다.
 * - 같은 모델(q8)에서도 batch 구성(패딩)에 따라 chunk 벡터가 달라져(1−cos 평균 약 2.7e-3) 상위 5개 순위가 바뀐다.
 *   batch 1은 구성과 무관하고 반복 실행 결과가 같다.
 * - 코어 2개 헤드리스 Chrome(WASM)에서 batch 8보다 약 2.2배, 16보다 약 3배 빨랐다(experiments/e3-relation DESIGN_DRAFT3 §10.2).
 * - 질의가 끼어들 때 기다리는 간격도 chunk 하나 분량으로 줄어든다.
 * 측정은 한 환경·한 번이라 다른 PC의 속도는 확인하지 못했다.
 */
const PREFETCH_BATCH_SIZE = 1;

let retriever: DenseRetriever | null = null;

/** 영속 임베딩 저장소. IndexedDB를 쓸 수 없는 환경이면 메모리 저장소로 대신한다. */
function createEmbeddingStore(): EmbeddingStore {
  if (typeof indexedDB === "undefined") return new InMemoryEmbeddingStore();
  return new PersistentEmbeddingStore({
    backend: idbEmbeddingBackend,
    // 벡터를 서로 바꿔 쓸 수 없게 만드는 조건: 모델 파일 리비전, 캐시 형식, batch 크기(구성에 따라 벡터가 달라진다, KI-27).
    // 모델 id와 dtype, 문서 접두어는 DenseRetriever의 namespace에 이미 들어 있다.
    salt: `rev${LOCAL_EMBEDDING_REVISION}|v${EMBEDDING_CACHE_VERSION}|b${PREFETCH_BATCH_SIZE}`,
  });
}

/** 번들러가 준 경로(`/assets/...`)는 확장 루트 기준이므로 확장 URL로 바꾼다. 이미 절대 URL이면 그대로 둔다. */
function extensionUrl(path: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(path) ? path : chrome.runtime.getURL(path);
}

/**
 * 로컬 Dense 검색기. 첫 호출에서 만들고 재사용한다(모델 로드와 chunk 임베딩 캐시를 공유).
 * chunk 임베딩은 IndexedDB(`embeddings` 스토어)에 영속화한다. 모델·접두어·모델 리비전·캐시 형식·batch 크기·chunk 본문이
 * 하나라도 다르면 저장된 벡터를 쓰지 않고 다시 계산한다(persistentEmbeddingStore.ts).
 */
export function getLocalRetriever(): DenseRetriever {
  if (!retriever) {
    const options: TransformersEmbedderOptions = {
      model: LOCAL_EMBEDDING_MODEL,
      dtype: "q8",
      device: "wasm",
      localModelPath: extensionUrl("models/"),
      wasmPaths: {
        mjs: extensionUrl(ortMjsUrl),
        wasm: extensionUrl(ortWasmUrl),
      },
    };
    // 모델 로드와 추론은 Web Worker에서 한다. 메인 스레드에서 돌리면 임베딩이 끝날 때까지
    // 사이드패널(이전 답변의 근거·참고문헌 팝오버 포함)이 반응하지 않는다.
    const embedder = new WorkerEmbedder({
      options,
      createWorker: () => new Worker(new URL("./embedWorker.ts", import.meta.url), { type: "module" }),
      createFallback: async () => {
        const { TransformersEmbedder } = await import("./transformersEmbedder.ts");
        return new TransformersEmbedder(options);
      },
    });
    const store = createEmbeddingStore();
    retriever = new DenseRetriever({
      embedder,
      store,
      // multilingual-e5 계열은 질의와 문서에 서로 다른 접두어를 요구한다.
      queryPrefix: "query: ",
      documentPrefix: "passage: ",
      // 질의가 진행 중인 batch 하나만 기다리도록 batch를 작게 나눈다.
      batchSize: PREFETCH_BATCH_SIZE,
    });
    // 모델·설정이 바뀌어 더는 쓸 수 없는 이전 벡터를 정리한다(파생 데이터. 논문은 다시 열 때 현재 설정으로 다시 계산된다).
    if (store instanceof PersistentEmbeddingStore) void store.pruneStale(retriever.namespace);
  }
  return retriever;
}

/**
 * 논문을 열었을 때 chunk 임베딩을 미리 계산한다(서버 전송 없음). 첫 질문의 대기 시간을 줄이는 준비 단계이며,
 * 실패해도 질문 시 다시 계산하므로 오류는 호출한 쪽에서 무시해도 된다.
 * 계산한 임베딩은 영속 저장소에 남아 다음에 같은 논문을 열면 다시 계산하지 않는다(`getLocalRetriever` 참고).
 */
export async function prefetchPaperEmbeddings(paperId: string): Promise<number> {
  const stored: TrailChunk[] = await globalPaperCache.getChunksForTrail([paperId]);
  return getLocalRetriever().prepare(filterSearchableChunks(stored));
}

/**
 * Trail 범위(paperIds)의 chunk를 IndexedDB에서 읽어 질문과 가까운 순서로 검색한다. 서버 전송은 없다.
 * 너무 짧은 chunk(제목형 라벨 등)는 검색 대상에서 뺀다(chunkFilter.ts).
 */
export async function searchTrail(
  text: string,
  paperIds: string[],
  topK: number = LOCAL_SEARCH_TOP_K
): Promise<RetrievalResult> {
  const stored: TrailChunk[] = await globalPaperCache.getChunksForTrail(paperIds);
  const chunks = filterSearchableChunks(stored);
  return getLocalRetriever().retrieve({ text, topK }, chunks);
}

/**
 * 서버가 만든 검색 계획(질의 목록)대로 Trail 범위를 검색하고 합친다. 서버 전송은 없다.
 * `paperIds`의 앞쪽(현재 읽는 논문)부터 초록을 붙인다(scope가 global인 질의). 초록은 이미 저장된 chunk 중 섹션 제목이 Abstract인 것이다.
 */
export async function searchTrailByPlan(
  plan: QueryPlan,
  paperIds: string[]
): Promise<PlanSearchResult> {
  const stored: TrailChunk[] = await globalPaperCache.getChunksForTrail(paperIds);
  const chunks = filterSearchableChunks(stored);
  const retriever = getLocalRetriever();
  return executePlan(plan, {
    retrieve: async (text, k) => (await retriever.retrieve({ text, topK: k }, chunks)).contexts,
    abstracts: selectAbstractContexts(stored, paperIds),
  });
}
