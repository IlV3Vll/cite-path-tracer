// 파서(arxivDocumentExtractor.iife.ts)를 단일 스크립트로 묶어 .work/extractor/extractor.js에 만든다.
//   cd extension && npx vite build -c ../experiments/common/scripts/vite.extractor.config.js
import { fileURLToPath } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export default {
  root: here("../../../extension"),
  build: {
    outDir: here("../.work/extractor"),
    emptyOutDir: true,
    minify: false,
    copyPublicDir: false,
    lib: { entry: here("../../../extension/src/lib/hopper/arxiv/arxivDocumentExtractor.iife.ts"), formats: ["iife"], name: "ArxivExtractor", fileName: () => "extractor.js" },
  },
};
