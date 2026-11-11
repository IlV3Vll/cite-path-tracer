/**
 * arXiv 식별자 정규화.
 *
 * paperId는 버전 접미사(v1, v2 ...)를 제거한 arXiv ID로 통일한다.
 * 같은 논문의 /html/2401.12345v1 과 /html/2401.12345v2 가 서로 다른 캐시 항목이 되거나,
 * 참고문헌의 arxivId(버전 제거됨)와 일치하지 않는 문제(KI-3)를 막기 위함이다.
 *
 * 지원 형식은 신형 ID(YYMM.NNNN[N])뿐이다. pageClassifier / arxivReferenceParser와 동일한 범위다.
 * 형식을 알 수 없는 입력은 임의로 가공하지 않고 공백만 제거해 돌려준다.
 */

const ARXIV_NEW_ID = /^(\d{4}\.\d{4,5})(?:v\d+)?$/i;

export function canonicalArxivId(raw: string): string {
  const id = raw
    .trim()
    .replace(/^arxiv:/i, "")
    .replace(/\/+$/, "");

  const match = id.match(ARXIV_NEW_ID);
  return match ? match[1] : id;
}
