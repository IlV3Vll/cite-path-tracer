import type { TrailChunk } from "../store/globalPaperCache";
import { globalPaperCache } from "../store/globalPaperCache";
// ORT wasm은 확장에 포함해 배포한다(D-12). Transformers.js 기본값은 jsdelivr CDN이라 쓰지 않는다.
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { filterSearchableChunks } from "./chunkFilter.ts";
import { DenseRetriever, InMemoryEmbeddingStore } from "./dense.ts";
import { TransformersEmbedder } from "./transformersEmbedder.ts";
import type { RetrievalResult, Retriever } from "./types.ts";

/**
 * 모델 가중치의 위치: `frontend/public/models/<LOCAL_EMBEDDING_MODEL>/` (저장소에 포함하지 않음).
 * `npm run model:install -- <원본 디렉터리>`로 해시를 확인하며 복사한다. 허브 구성은 docs/04 §10 D-12 참고.
 */
export const LOCAL_EMBEDDING_MODEL = "Xenova/multilingual-e5-small";

/** 기본 검색 후보 수. 튜닝한 값이 아니다. */
export const LOCAL_SEARCH_TOP_K = 5;

let retriever: Retriever | null = null;

/** 번들러가 준 경로(`/assets/...`)는 확장 루트 기준이므로 확장 URL로 바꾼다. 이미 절대 URL이면 그대로 둔다. */
function extensionUrl(path: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(path) ? path : chrome.runtime.getURL(path);
}

/**
 * 로컬 Dense 검색기. 첫 호출에서 만들고 재사용한다(모델 로드와 chunk 임베딩 캐시를 공유).
 * 임베딩 캐시는 메모리뿐이라 사이드패널을 닫으면 사라진다. 영속화는 저장 정책이 정해진 뒤에 한다.
 */
export function getLocalRetriever(): Retriever {
  if (!retriever) {
    const embedder = new TransformersEmbedder({
      model: LOCAL_EMBEDDING_MODEL,
      dtype: "q8",
      device: "wasm",
      localModelPath: extensionUrl("models/"),
      wasmPaths: {
        mjs: extensionUrl(ortMjsUrl),
        wasm: extensionUrl(ortWasmUrl),
      },
    });
    retriever = new DenseRetriever({
      embedder,
      store: new InMemoryEmbeddingStore(),
      // multilingual-e5 계열은 질의와 문서에 서로 다른 접두어를 요구한다.
      queryPrefix: "query: ",
      documentPrefix: "passage: ",
    });
  }
  return retriever;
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
