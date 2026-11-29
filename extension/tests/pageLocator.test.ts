import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SECTION_SELECTOR,
  TEXT_HEAD_CHARS,
  locateEvidenceInPage,
  type LocateHow,
  type LocatorBrowser,
} from "../src/lib/chat/pageLocator.ts";

test("SECTION_SELECTOR가 파서의 값과 같다(파서는 주입 격리 때문에 값을 함수 안에 둔다)", () => {
  const source = readFileSync(new URL("../src/lib/hopper/arxiv/arxivParser.ts", import.meta.url), "utf8");
  const block = /const SECTION_SELECTOR = \[([\s\S]*?)\]\.join\(', '\)/.exec(source);
  assert.ok(block, "파서에서 SECTION_SELECTOR를 찾지 못했다");
  const fromParser = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).join(", ");
  assert.equal(SECTION_SELECTOR, fromParser);
});

test("수식 텍스트 규칙(alttext → LaTeX 주석 → 렌더링 글자)이 파서와 페이지 이동에서 같다(KI-14)", () => {
  const parser = readFileSync(new URL("../src/lib/hopper/arxiv/arxivParser.ts", import.meta.url), "utf8");
  const locator = readFileSync(new URL("../src/lib/chat/pageLocator.ts", import.meta.url), "utf8");
  const chain = (src: string) => {
    const m = /getAttribute\(['"]alttext['"]\)[\s\S]*?m\.textContent \?\?/.exec(src);
    assert.ok(m, "수식 대체 규칙을 찾지 못했다");
    return m[0].replace(/['"]/g, "'").replace(/\s+/g, "");
  };
  assert.equal(chain(locator), chain(parser));
});

interface Calls {
  focused: number[];
  opened: string[];
  waited: number[];
  scrolled: Array<{ tabId: number; args: unknown[] }>;
}

function fakeBrowser(options: {
  tabs?: Array<{ id: number; url: string; active: boolean; windowId?: number }>;
  loadOk?: boolean;
  scrollResult?: LocateHow | null;
  throwOnScroll?: boolean;
}): { browser: LocatorBrowser; calls: Calls } {
  const calls: Calls = { focused: [], opened: [], waited: [], scrolled: [] };
  const browser: LocatorBrowser = {
    listPaperTabs: async () => options.tabs ?? [],
    focusTab: async (tab) => void calls.focused.push(tab.id),
    openTab: async (url) => {
      calls.opened.push(url);
      return { id: 99 };
    },
    waitForLoad: async (tabId) => {
      calls.waited.push(tabId);
      return options.loadOk ?? true;
    },
    runScroll: async (tabId, args) => {
      if (options.throwOnScroll) throw new Error("주입 실패");
      calls.scrolled.push({ tabId, args });
      return options.scrollResult === undefined ? "paragraph" : options.scrollResult;
    },
  };
  return { browser, calls };
}

const target = {
  paperId: "1706.03762",
  chunkId: "S3.SS2.SSS1_p2",
  preview: "We call our particular attention",
  url: "https://arxiv.org/html/1706.03762v7#S3",
};

test("열린 탭이 있으면 새 탭을 열지 않고 그 탭을 활성화해 스크롤한다(버전 접미사 무시)", async () => {
  const { browser, calls } = fakeBrowser({
    tabs: [
      { id: 5, url: "https://arxiv.org/html/2401.00001v1", active: true },
      { id: 7, url: "https://arxiv.org/html/1706.03762v7#S3", active: false },
    ],
  });
  const result = await locateEvidenceInPage(target, browser);
  assert.deepEqual(result, { ok: true, how: "paragraph", openedNewTab: false });
  assert.deepEqual(calls.focused, [7]);
  assert.deepEqual(calls.opened, []);
  assert.deepEqual(calls.scrolled[0].args, ["S3.SS2.SSS1", 2, target.preview, SECTION_SELECTOR, TEXT_HEAD_CHARS]);
});

test("같은 논문 탭이 여럿이면 활성 탭을 쓴다", async () => {
  const { browser, calls } = fakeBrowser({
    tabs: [
      { id: 1, url: "https://arxiv.org/html/1706.03762v1", active: false },
      { id: 2, url: "https://arxiv.org/html/1706.03762v7", active: true },
    ],
  });
  await locateEvidenceInPage(target, browser);
  assert.deepEqual(calls.focused, [2]);
});

test("열린 탭이 없으면 논문을 새 탭으로 열고 섹션 앵커를 붙이며 로드를 기다린 뒤 스크롤한다", async () => {
  const { browser, calls } = fakeBrowser({ tabs: [{ id: 5, url: "https://arxiv.org/html/2401.00001v1", active: true }] });
  const result = await locateEvidenceInPage(target, browser);
  assert.deepEqual(result, { ok: true, how: "paragraph", openedNewTab: true });
  assert.deepEqual(calls.opened, ["https://arxiv.org/html/1706.03762v7#S3.SS2.SSS1"]);
  assert.deepEqual(calls.waited, [99]);
  assert.equal(calls.scrolled[0].tabId, 99);
});

test("논문 주소를 모르면 paperId로 arXiv HTML 주소를 만든다", async () => {
  const { browser, calls } = fakeBrowser({});
  await locateEvidenceInPage({ ...target, url: undefined }, browser);
  assert.deepEqual(calls.opened, ["https://arxiv.org/html/1706.03762#S3.SS2.SSS1"]);
});

test("섹션 id를 모르는 chunk(sec-N)는 앵커 없이 연다", async () => {
  const { browser, calls } = fakeBrowser({});
  await locateEvidenceInPage({ ...target, chunkId: "sec-1_p0" }, browser);
  assert.deepEqual(calls.opened, ["https://arxiv.org/html/1706.03762v7"]);
  assert.equal(calls.scrolled[0].args[0], null);
});

test("새 탭 로드가 제한 시간 안에 끝나지 않으면 failed", async () => {
  const { browser, calls } = fakeBrowser({ loadOk: false });
  assert.deepEqual(await locateEvidenceInPage(target, browser), { ok: false, reason: "failed" });
  assert.deepEqual(calls.scrolled, []);
});

test("페이지에서 위치를 못 찾으면 not-found, 주입이 실패하면 failed", async () => {
  const notFound = fakeBrowser({ tabs: [{ id: 7, url: "https://arxiv.org/html/1706.03762v7", active: true }], scrollResult: null });
  assert.deepEqual(await locateEvidenceInPage(target, notFound.browser), { ok: false, reason: "not-found" });
  const failing = fakeBrowser({ tabs: [{ id: 7, url: "https://arxiv.org/html/1706.03762v7", active: true }], throwOnScroll: true });
  assert.deepEqual(await locateEvidenceInPage(target, failing.browser), { ok: false, reason: "failed" });
});

test("확장 환경이 아니면 unavailable, chunkId가 이상하면 bad-chunk", async () => {
  assert.deepEqual(await locateEvidenceInPage(target, null), { ok: false, reason: "unavailable" });
  const { browser } = fakeBrowser({});
  assert.deepEqual(await locateEvidenceInPage({ ...target, chunkId: "nopara" }, browser), { ok: false, reason: "bad-chunk" });
});

test("표 chunk는 인자에 \"table\"을 덧붙여 이동하고, 문단 chunk의 인자는 그대로다", async () => {
  const tabs = [{ id: 7, url: "https://arxiv.org/html/1706.03762v7", active: true }];
  const table = fakeBrowser({ tabs });
  await locateEvidenceInPage({ ...target, chunkId: "S6.SS3_t0", preview: "Table 4: The Transformer generalizes" }, table.browser);
  assert.deepEqual(table.calls.scrolled[0].args, ["S6.SS3", 0, "Table 4: The Transformer generalizes", SECTION_SELECTOR, TEXT_HEAD_CHARS, "table"]);
  const paragraph = fakeBrowser({ tabs });
  await locateEvidenceInPage(target, paragraph.browser);
  assert.equal(paragraph.calls.scrolled[0].args.length, 5);
});
