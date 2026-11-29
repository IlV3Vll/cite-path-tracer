export type Tokenizer = (text: string) => string[];

// 한글, 한자, 가나는 각각 하나의 연속열로, 그 밖의 문자·숫자(라틴 등)는 이 세 문자 체계를 제외한 연속열로 분리한다.
// 이렇게 해야 "Transformer의"가 "transformer" + "의"로 나뉘어 영어 용어가 조사와 붙지 않는다.
const CJK = String.raw`\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
const TOKEN_PATTERN = new RegExp(
  String.raw`[\p{Script=Hangul}]+|[\p{Script=Han}]+|[\p{Script=Hiragana}\p{Script=Katakana}]+|(?:(?![${CJK}])[\p{L}\p{N}])+`,
  "gu",
);

/**
 * 기본 토크나이저: NFKC 정규화 → 소문자 → 문자 체계별 연속열(한글, 한자, 가나, 그 외 문자·숫자)
 * → 길이 2 미만 제거.
 *
 * 어간 추출, 형태소 분석, 불용어 제거, 수식 처리는 하지 않는다. 한글 어절은 조사가 붙은 채 하나의
 * 토큰이므로 한국어 질문과 영어 본문 사이의 어휘 일치는 생기지 않는다(교차언어 검색은 Dense 등 다른
 * 1단계가 필요하다). 이런 처리가 이 데이터에서 도움이 되는지는 실험으로 확인할 사항이며, 필요하면
 * Bm25Retriever에 다른 토크나이저를 주입한다.
 */
export const defaultTokenizer: Tokenizer = (text) => {
  const tokens = text.normalize("NFKC").toLowerCase().match(TOKEN_PATTERN);
  return tokens ? tokens.filter((t) => t.length >= 2) : [];
};
