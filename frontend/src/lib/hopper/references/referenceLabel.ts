/**
 * 논문이 참고문헌에 붙인 번호("[3]", "3", "3.")를 숫자 문자열로 읽는다.
 * 저자-연도 방식처럼 숫자 번호가 아니면 null이다.
 *
 * 사이드패널이 예전에 쓰던 순번(목록에서의 위치 + 1)은 논문의 인쇄 번호와 다를 수 있어서,
 * 사용자가 본문의 "[23]"을 목록과 맞춰 볼 때는 이 값을 쓴다.
 */
export function printedReferenceNumber(label: string | null | undefined): string | null {
  const m = (label ?? "").trim().match(/^\[?\s*(\d{1,4})\s*\]?\.?$/);
  return m ? m[1] : null;
}
