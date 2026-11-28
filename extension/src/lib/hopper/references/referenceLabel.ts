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

/**
 * 참고문헌 목록을 논문의 인쇄 번호 순으로 정렬한다.
 * 모든 항목에 숫자 번호가 있을 때만 정렬하고, 하나라도 없으면(저자-연도 방식 등) 원래 순서를 그대로 둔다.
 * 번호가 같으면 원래 순서를 유지한다(안정 정렬). 입력 배열은 바꾸지 않는다.
 */
export function sortByPrintedNumber<T extends { label?: string | null }>(
  entries: ReadonlyArray<readonly [string, T]>,
): Array<readonly [string, T]> {
  const numbered = entries.map((entry, order) => ({
    entry,
    order,
    n: printedReferenceNumber(entry[1].label),
  }));
  if (numbered.length === 0 || numbered.some((x) => x.n === null)) return [...entries];
  return numbered
    .sort((a, b) => Number(a.n) - Number(b.n) || a.order - b.order)
    .map((x) => x.entry);
}
