import { ArxivDocumentExtractor } from "./arxivParser";
import type { ArxivParseResult } from "./arxivParser";

type ExtractorGlobal = typeof globalThis & {
  __citationTrailArxivExtractor?: () => ArxivParseResult;
};

(globalThis as ExtractorGlobal).__citationTrailArxivExtractor = () => {
  return ArxivDocumentExtractor.extract();
};