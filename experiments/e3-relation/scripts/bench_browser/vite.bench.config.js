// 브라우저(WASM) 임베딩 속도·벡터 측정용 번들. 제품의 embedWorker.ts(TransformersEmbedder 포함)를 그대로 Worker로 묶는다.
//   cd frontend && npx vite build -c ../experiments/e3-relation/scripts/bench_browser/vite.bench.config.js
import { fileURLToPath } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ort = here("../../../../frontend/node_modules/onnxruntime-web/dist/");
export default {
  root: here("."),
  base: "./",
  resolve: {
    alias: [{ find: /^onnxruntime-web\/(ort-wasm-simd-threaded\.(?:wasm|mjs))(\?.*)?$/, replacement: ort + "$1$2" }],
  },
  worker: { format: "es" },
  build: { rollupOptions: { input: { index: here("index.html"), product: here("product.html") } }, outDir: here("../../.work/bench_dist"), emptyOutDir: true, minify: false, copyPublicDir: false },
};
