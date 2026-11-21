/**
 * 후보 선택 전략 (실험용, 제품 코드 아님).
 *
 * Adaptive-k: Taguchi et al., "Efficient Context Selection for Long-Context QA: No Tuning, No Iteration,
 * Just Adaptive-k" (EMNLP 2025, arXiv 2506.08479). 논문 설명(HTML 요약)을 보고 구현했고 공식 코드와 대조하지
 * 않았다: 유사도를 내림차순 정렬 → 인접 차이가 가장 큰 지점에서 k 결정 → 여유분(buffer)을 더함, 간격 탐색은
 * 상위 90% 구간으로 제한. 논문 기본 여유분은 5.
 */

/** @param {number[]} scoresDesc 내림차순 점수 */
export function adaptiveK(scoresDesc, { buffer = 5, searchFraction = 0.9 } = {}) {
  const n = scoresDesc.length;
  if (n <= 1) return n;
  const m = Math.max(2, Math.ceil(n * searchFraction)); // 간격을 찾을 상위 구간의 길이
  let best = 0;
  let bestDrop = -Infinity;
  for (let i = 0; i < m - 1; i++) {
    const drop = scoresDesc[i] - scoresDesc[i + 1];
    if (drop > bestDrop) {
      bestDrop = drop;
      best = i;
    }
  }
  return Math.min(n, best + 1 + buffer);
}

export const fixedK = (k) => (scoresDesc) => Math.min(k, scoresDesc.length);

/** 1위 점수에서 delta 이내인 후보를 모두(최소 1개) 고른다. */
export const relativeThreshold = (delta) => (scoresDesc) => {
  let k = 0;
  while (k < scoresDesc.length && scoresDesc[k] >= scoresDesc[0] - delta) k++;
  return Math.max(1, k);
};

export const adaptive = (opts) => (scoresDesc) => adaptiveK(scoresDesc, opts);
