// 제품의 searchTrail(IndexedDB 읽기, 짧은 chunk 제외, 질의 임베딩, DenseRetriever 순위)을 그대로 호출하는 하네스.
// 하네스 보정(제품 코드는 바꾸지 않음): ① chrome.runtime.getURL을 루트 상대 경로로 대체(확장 밖 페이지라 chrome이 없다. 경로가
// http(s) URL이면 Transformers.js가 토크나이저를 불러오지 않아 루트 상대 경로로 준다), ② 저장은 제품의 buildCachedPaper·globalPaperCache.setPaper.
(globalThis as any).chrome = { runtime: { getURL: (p: string) => new URL(p, location.origin + "/").pathname } };

import { buildCachedPaper } from "../../../frontend/src/lib/store/paperModel.ts";
import { globalPaperCache } from "../../../frontend/src/lib/store/globalPaperCache.ts";
import { searchTrail } from "../../../frontend/src/lib/retrieval/localSearch.ts";

type Item = { id: string; question: string; current: string; trails: Record<string, string[]> };

(window as any).runProduct = async () => {
  const plan: { papers: string[]; items: Item[] } = await (await fetch("/plan.json")).json();
  for (const key of plan.papers) {
    const d = await (await fetch(`/parsed/${key}.json`)).json();
    await globalPaperCache.setPaper(buildCachedPaper({ paperId: key, title: d.title, sourceUrl: `https://arxiv.org/html/${key}`, references: d.references, sections: d.sections, citations: d.citations }));
  }
  const rows: any[] = [];
  const t0 = performance.now();
  let n = 0;
  for (const it of plan.items) {
    const a = await searchTrail(it.question, [it.current], 5);
    const row: any = { id: it.id, A: a.contexts.map((c) => c.paperId + ":" + c.chunkId), B: {} };
    for (const [d, ids] of Object.entries(it.trails)) {
      const b = await searchTrail(it.question, ids, 5);
      row.B[d] = b.contexts.map((c) => c.paperId + ":" + c.chunkId);
    }
    rows.push(row);
    if (++n % 6 === 0) console.log(`progress ${n}/${plan.items.length} ${((performance.now() - t0) / 1000).toFixed(0)}s`);
  }
  return { rows, totalMs: performance.now() - t0, crossOriginIsolated: (self as any).crossOriginIsolated, hardwareConcurrency: navigator.hardwareConcurrency };
};
