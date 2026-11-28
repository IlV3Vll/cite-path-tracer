import { canonicalArxivId } from "../ids/arxivId.ts";
import { parseChunkId } from "./citations.ts";

/*
 * 근거 한 건의 원문 위치로 논문 페이지를 이동한다.
 * 이미 열린 arXiv HTML 탭이 있으면 그 탭을 활성화해 해당 문단으로 스크롤하고, 없으면 논문을 새 탭으로 열어 이동한다.
 * 새 manifest 권한이 필요 없다: `scripting`과 `https://arxiv.org/*` 호스트 권한으로 URL 조회·스크립트 주입·탭 활성화가 된다.
 * 서버로는 아무것도 보내지 않는다.
 */

/**
 * 파서(arxivParser.ts)의 SECTION_SELECTOR와 같아야 한다. 파서는 주입 격리를 위해 값을 함수 안에 두므로 여기서 한 번 더 적고,
 * 두 값이 어긋나지 않는지는 테스트(pageLocator.test.ts)가 파서 소스와 비교해 확인한다.
 */
export const SECTION_SELECTOR = [
  "section.ltx_section",
  "section.ltx_subsection",
  "section.ltx_subsubsection",
  "section.ltx_appendix",
  "section.ltx_paragraph",
  ".ltx_abstract",
].join(", ");

/** 본문 앞부분 비교에 쓰는 글자 수. 파서와 같은 방식으로 수식을 한 번만 세지만(KI-14), 어긋날 경우를 위해 앞부분만 본다. */
export const TEXT_HEAD_CHARS = 40;

export type LocateHow = "paragraph" | "text" | "section";

/**
 * 페이지 안에서 chunk에 해당하는 문단을 찾아 스크롤하고 잠깐 강조한다.
 * ⚠️ `chrome.scripting.executeScript({ func })`로 주입되므로 외부 스코프(import, 모듈 상수)를 참조하지 않는다.
 *
 * 찾는 순서: (1) 섹션 id + 섹션 안 문단 순번(파서가 chunkId를 만든 규칙과 같다), 본문 앞부분이 다르면 같은 섹션에서
 * 앞부분이 같은 문단을 우선한다. (2) 섹션 id가 없거나 못 찾으면 문서 전체에서 앞부분이 같은 문단. (3) 섹션 요소.
 * 아무것도 못 찾으면 null이다.
 */
export function scrollToChunkInPage(
  sectionId: string | null,
  index: number,
  textHead: string,
  sectionSelector: string,
  headChars: number,
  kind: "paragraph" | "table" = "paragraph"
): LocateHow | null {
  const collapse = (t: string) => t.replace(/\s+/g, " ").trim();
  // 파서(arxivParser.ts)의 plainText와 같은 규칙: `<math>`는 alttext(LaTeX) 한 번만 센다. 파서는 chunk 텍스트를 이 규칙으로 만들므로
  // 페이지의 문단도 같은 규칙으로 읽어야 앞부분이 일치한다(주입 격리 때문에 파서와 코드를 나눠 쓸 수 없다. 두 구현이 같은지는 테스트가 확인한다).
  const pageText = (el: Element): string => {
    if (!el.querySelector("math")) return el.textContent || "";
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll("math").forEach((m) => {
      const alt =
        m.getAttribute("alttext") ??
        m.querySelector('annotation[encoding="application/x-tex"]')?.textContent ??
        m.querySelector("semantics")?.firstElementChild?.textContent ??
        m.textContent ??
        "";
      m.replaceWith(document.createTextNode(alt));
    });
    return clone.textContent || "";
  };
  const head = collapse(textHead).slice(0, headChars).toLowerCase();
  // 문단은 앞부분이 같은지, 표는 캡션이 앞이든 뒤든 앞부분이 들어 있는지로 본다.
  const startsWithHead = (p: Element) =>
    head !== "" &&
    (kind === "table" ? collapse(pageText(p)).toLowerCase().includes(head) : collapse(pageText(p)).toLowerCase().startsWith(head));
  const blockSelector = kind === "table" ? "figure.ltx_table" : "p.ltx_p";

  let target: Element | null = null;
  let how: LocateHow | null = null;
  const section = sectionId ? document.getElementById(sectionId) : null;

  if (section) {
    // 파서와 같은 조건: 이 섹션에 직접 속하고(하위 섹션 제외) 글자가 있는 p.ltx_p(표 chunk는 figure.ltx_table)
    const paragraphs = Array.from(section.querySelectorAll(blockSelector)).filter(
      (p) => p.closest(sectionSelector) === section && collapse(pageText(p)) !== ""
    );
    const byIndex = paragraphs[index];
    if (byIndex && (head === "" || startsWithHead(byIndex))) {
      target = byIndex;
      how = "paragraph";
    } else {
      const byText = head !== "" ? paragraphs.find(startsWithHead) : undefined;
      if (byText) {
        target = byText;
        how = "paragraph";
      } else if (byIndex) {
        target = byIndex; // 앞부분이 달라도 순번을 믿는다
        how = "paragraph";
      }
    }
  }
  if (!target && head !== "") {
    const byText = Array.from(document.querySelectorAll(blockSelector)).find(startsWithHead);
    if (byText) {
      target = byText;
      how = "text";
    }
  }
  if (!target && section) {
    target = section;
    how = "section";
  }
  if (!target || !how) return null;

  target.scrollIntoView({ behavior: "smooth", block: "center" });
  if (how !== "section") {
    // 같은 문단을 연달아 눌러도 강조가 남지 않도록, 원래 스타일은 요소마다 처음 한 번만 기록하고 타이머는 하나만 둔다.
    type Flash = { before: { transition: string; background: string }; timer: number };
    const el = target as HTMLElement & { __citeTrailFlash?: Flash };
    const flash: Flash = el.__citeTrailFlash ?? {
      before: { transition: el.style.transition, background: el.style.backgroundColor },
      timer: 0,
    };
    clearTimeout(flash.timer);
    el.__citeTrailFlash = flash;
    el.style.transition = "background-color 0.4s";
    el.style.backgroundColor = "rgba(255, 214, 102, 0.6)";
    flash.timer = window.setTimeout(() => {
      el.style.backgroundColor = flash.before.background;
      flash.timer = window.setTimeout(() => {
        el.style.transition = flash.before.transition;
        delete el.__citeTrailFlash;
      }, 500);
    }, 2500);
  }
  return how;
}

export interface LocateTarget {
  paperId: string;
  chunkId: string;
  /** 본문 앞부분(근거 미리보기). 위치를 확인하는 데 쓴다. */
  preview: string;
  /** 논문 주소. 열린 탭이 없을 때 새 탭으로 연다. 없으면 paperId로 arXiv HTML 주소를 만든다. */
  url?: string;
}

export type LocateResult =
  | { ok: true; how: LocateHow; openedNewTab: boolean }
  | { ok: false; reason: "unavailable" | "bad-chunk" | "not-found" | "failed" };

/** 브라우저 API 중 이동에 쓰는 것만 모은 경계. 테스트에서 가짜로 바꾼다. */
export interface LocatorBrowser {
  /** `https://arxiv.org/html/*` 탭 목록 */
  listPaperTabs(): Promise<Array<{ id: number; url: string; active: boolean; windowId?: number }>>;
  focusTab(tab: { id: number; windowId?: number }): Promise<void>;
  openTab(url: string): Promise<{ id: number }>;
  /** 탭 로드가 끝나기를 기다린다. 제한 시간 안에 끝나지 않으면 false. */
  waitForLoad(tabId: number, timeoutMs: number): Promise<boolean>;
  runScroll(tabId: number, args: Parameters<typeof scrollToChunkInPage>): Promise<LocateHow | null>;
}

export const NEW_TAB_LOAD_TIMEOUT_MS = 20_000;

function arxivIdOfUrl(url: string): string | null {
  const match = /^https:\/\/arxiv\.org\/html\/([^/?#]+)/.exec(url);
  return match ? canonicalArxivId(match[1]) : null;
}

export async function locateEvidenceInPage(target: LocateTarget, browser: LocatorBrowser | null = chromeBrowser()): Promise<LocateResult> {
  if (!browser) return { ok: false, reason: "unavailable" };
  const location = parseChunkId(target.chunkId);
  if (!location) return { ok: false, reason: "bad-chunk" };
  // 문단 chunk는 기존 5개 인자 그대로 두고, 표일 때만 종류를 덧붙인다.
  const args: Parameters<typeof scrollToChunkInPage> =
    location.kind === "table"
      ? [location.sectionId, location.index, target.preview, SECTION_SELECTOR, TEXT_HEAD_CHARS, "table"]
      : [location.sectionId, location.index, target.preview, SECTION_SELECTOR, TEXT_HEAD_CHARS];

  try {
    const paperId = canonicalArxivId(target.paperId);
    const open = (await browser.listPaperTabs()).filter((tab) => arxivIdOfUrl(tab.url) === paperId);
    const existing = open.find((tab) => tab.active) ?? open[0];

    let tabId: number;
    let openedNewTab = false;
    if (existing) {
      tabId = existing.id;
      await browser.focusTab(existing);
    } else {
      const base = (target.url ?? `https://arxiv.org/html/${paperId}`).replace(/#.*$/, "");
      const tab = await browser.openTab(location.sectionId ? `${base}#${location.sectionId}` : base);
      tabId = tab.id;
      openedNewTab = true;
      if (!(await browser.waitForLoad(tabId, NEW_TAB_LOAD_TIMEOUT_MS))) return { ok: false, reason: "failed" };
    }

    const how = await browser.runScroll(tabId, args);
    return how ? { ok: true, how, openedNewTab } : { ok: false, reason: "not-found" };
  } catch (error) {
    console.warn("[pageLocator] 페이지 이동 실패:", error);
    return { ok: false, reason: "failed" };
  }
}

/** 확장 환경의 실제 브라우저 API. 확장 밖(테스트, 일반 페이지)에서는 null이다. */
export function chromeBrowser(): LocatorBrowser | null {
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.scripting?.executeScript) return null;
  return {
    async listPaperTabs() {
      const tabs = await chrome.tabs.query({ url: ["https://arxiv.org/html/*"] });
      return tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number; url: string } => typeof tab.id === "number" && typeof tab.url === "string")
        .map((tab) => ({ id: tab.id, url: tab.url, active: tab.active, windowId: tab.windowId }));
    },
    async focusTab(tab) {
      await chrome.tabs.update(tab.id, { active: true });
      if (typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true });
    },
    async openTab(url) {
      const tab = await chrome.tabs.create({ url, active: true });
      if (typeof tab.id !== "number") throw new Error("새 탭 ID를 알 수 없습니다.");
      return { id: tab.id };
    },
    waitForLoad(tabId, timeoutMs) {
      return new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve(ok);
        };
        const listener = (id: number, info: { status?: string }) => {
          if (id === tabId && info.status === "complete") finish(true);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        chrome.tabs.onUpdated.addListener(listener);
        // 이미 끝난 탭일 수 있으므로 현재 상태도 확인한다.
        chrome.tabs.get(tabId).then((tab) => tab.status === "complete" && finish(true), () => finish(false));
      });
    },
    async runScroll(tabId, args) {
      const results = await chrome.scripting.executeScript({ target: { tabId }, func: scrollToChunkInPage, args });
      return (results?.[0]?.result as LocateHow | null | undefined) ?? null;
    },
  };
}
