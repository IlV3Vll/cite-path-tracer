import type { TrailChunk } from "../store/globalPaperCache";

/**
 * 검색 대상에서 뺄 chunk의 최소 길이(공백을 하나로 줄인 뒤의 글자 수).
 *
 * 그림·표 안의 라벨이나 제목형 문구(예: "Multi-Head Attention", 20~28자)가 별도 chunk가 되어
 * 무관한 질의의 상위 결과를 차지하는 것을 막는다. 임시 값이며 실제 논문의 길이 분포로 검증하지 않았다
 * (논문 1편 기준 chunk 66개, 최소 20자, 중앙값 360자). 값이 크면 짧지만 의미 있는 문장도 빠진다.
 */
export const MIN_SEARCHABLE_CHUNK_CHARS = 50;

export function searchableLength(text: string): number {
  return text.replace(/\s+/g, " ").trim().length;
}

/**
 * 검색 pool에서 짧은 chunk를 제외한다. 저장된 chunk와 chunkId는 바꾸지 않으므로
 * 인용 위치(chunkId)와 캐시에는 영향이 없고, 기준을 바꾸면 바로 반영된다.
 */
export function filterSearchableChunks<T extends Pick<TrailChunk, "text">>(
  chunks: T[],
  minChars: number = MIN_SEARCHABLE_CHUNK_CHARS
): T[] {
  return chunks.filter((c) => searchableLength(c.text) >= minChars);
}
