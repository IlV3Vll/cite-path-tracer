export type Tokenizer = (text: string) => string[];

/**
 * 기본 토크나이저: NFKC 정규화 → 소문자 → 문자·숫자 연속열 → 길이 2 미만 제거.
 *
 * 어간 추출, 불용어 제거, 수식 처리는 하지 않는다. 이런 처리가 이 데이터에서 도움이 되는지는
 * 실험으로 확인할 사항이며, 필요하면 Bm25Retriever에 다른 토크나이저를 주입한다.
 */
export const defaultTokenizer: Tokenizer = (text) => {
  const tokens = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu);
  return tokens ? tokens.filter((t) => t.length >= 2) : [];
};
