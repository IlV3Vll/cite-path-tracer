// 모델 경로는 http(s) URL이 아닌 루트 상대 경로로 준다. Transformers.js(4.3.2)는 localModelPath가 http(s) URL이면 "파일 존재 확인"을 건너뛰어
// (확장의 chrome-extension:// URL에서는 확인됨) 토크나이저를 불러오지 않기 때문이다. 계산에는 영향이 없다.
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";

type Chunk = { paper: string; gi: number; text: string };
const abs = (p: string) => new URL(p, location.href).href;

const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

(window as any).runBench = async (sizes: number[]) => {
  const chunks: Chunk[] = await (await fetch("./chunks.json")).json();
  const worker = new Worker(new URL("./bench_worker.ts", import.meta.url), { type: "module" });
  let nextId = 1;
  const pending = new Map<number, (m: any) => void>();
  worker.addEventListener("message", (e) => { pending.get(e.data.id)?.(e.data); pending.delete(e.data.id); });
  const request = (msg: any) => new Promise<any>((res) => { const id = nextId++; pending.set(id, res); worker.postMessage({ ...msg, id }); });

  const t0 = performance.now();
  const init = await request({ type: "init", options: { model: "Xenova/multilingual-e5-small", dtype: "q8", device: "wasm", localModelPath: "/models/", wasmPaths: { mjs: abs(ortMjsUrl), wasm: abs(ortWasmUrl) } } });
  if (!init.ok) throw new Error("init 실패: " + init.error);
  console.log("init", JSON.stringify(init.info));
  const loadMs = performance.now() - t0;
  await request({ type: "embed", texts: chunks.slice(0, 8).map((c) => c.text) }); // 예열(JIT·스레드 시작)

  const runs: any[] = [];
  const vecs: Record<string, number[][]> = {};
  for (const size of sizes) {
    const out: number[][] = new Array(chunks.length);
    const start = performance.now();
    let s = 0;
    while (s < chunks.length) {
      let e = s; while (e < chunks.length && chunks[e].paper === chunks[s].paper) e++;
      for (let i = s; i < e; i += size) {
        const j = Math.min(i + size, e);
        const r = await request({ type: "embed", texts: chunks.slice(i, j).map((c) => c.text) });
        if (!r.ok) throw new Error(r.error);
        r.vectors.forEach((v: number[], k: number) => { out[i + k] = v; });
      }
      s = e;
    }
    const ms = performance.now() - start;
    runs.push({ size, ms, perChunkMs: ms / chunks.length });
    vecs[String(runs.length - 1) + ":" + size] = out;
  }
  // 첫 batch 1 실행 대비 다른 실행의 벡터 차이
  const keys = Object.keys(vecs);
  const base = vecs[keys[0]];
  const diffs = keys.slice(1).map((k) => {
    let mc = 0, sc = 0, mx = 0;
    base.forEach((v, i) => { const c = 1 - dot(v, vecs[k][i]); mc = Math.max(mc, c); sc += c; for (let d = 0; d < v.length; d++) mx = Math.max(mx, Math.abs(v[d] - vecs[k][i][d])); });
    return { run: k, maxAbs: mx, maxOneMinusCos: mc, meanOneMinusCos: sc / base.length };
  });
  return {
    crossOriginIsolated: (self as any).crossOriginIsolated, hardwareConcurrency: navigator.hardwareConcurrency,
    chunks: chunks.length, loadMs, runs, diffs,
    gi: chunks.map((c) => c.gi), firstRunVectors: base,
  };
};
