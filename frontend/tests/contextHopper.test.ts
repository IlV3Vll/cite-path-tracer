import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractorFilesFromManifest,
  harvestWithScripting,
  type ScriptingApi,
} from "../src/lib/hopper/contextHopper.ts";

const PARSED = { paperId: "1706.03762", title: "t", sections: [], citations: [], references: {}, diagnostics: {} };

/** 가짜 chrome.scripting: 파서가 들어 있는지(installed)에 따라 probe 결과를 돌려주고, files를 받으면 설치한다. */
function fakeScripting(opts: { installed: boolean; installOnFiles?: boolean; installAfterProbes?: number; data?: unknown }) {
  const calls: Array<{ kind: "probe" | "files"; files?: string[] }> = [];
  let installed = opts.installed;
  let probesAfterFiles = 0;
  let filesInjected = false;
  const api: ScriptingApi = {
    async executeScript(injection) {
      if (injection.files) {
        calls.push({ kind: "files", files: injection.files });
        filesInjected = true;
        return [{}];
      }
      calls.push({ kind: "probe" });
      if (filesInjected && opts.installOnFiles !== false) {
        probesAfterFiles++;
        if (probesAfterFiles > (opts.installAfterProbes ?? 0)) installed = true;
      }
      const data = "data" in opts ? opts.data : PARSED;
      return [{ result: installed ? { status: "ok", data } : { status: "missing" } }];
    },
  };
  return { api, calls };
}

test("파서가 이미 있으면 파일을 넣지 않고 바로 결과를 돌려준다", async () => {
  const { api, calls } = fakeScripting({ installed: true });
  const out = await harvestWithScripting(api, 1, { extractorFiles: ["x.js"] });
  assert.equal(out.paperId, "1706.03762");
  assert.deepEqual(calls.map((c) => c.kind), ["probe"]);
});

test("파서가 없는 탭(빌드 전에 열린 페이지)이면 파서를 넣고 다시 파싱한다", async () => {
  const { api, calls } = fakeScripting({ installed: false });
  const out = await harvestWithScripting(api, 1, { extractorFiles: ["src/a/arxivDocumentExtractor.iife.js"], retryDelayMs: 0 });
  assert.equal(out.paperId, "1706.03762");
  assert.deepEqual(calls.map((c) => c.kind), ["probe", "files", "probe"]);
  assert.deepEqual(calls[1].files, ["src/a/arxivDocumentExtractor.iife.js"]);
});

test("파일을 넣은 직후에는 아직 없어도 몇 번 더 기다렸다가 파싱한다", async () => {
  const { api, calls } = fakeScripting({ installed: false, installAfterProbes: 2 });
  const out = await harvestWithScripting(api, 1, { extractorFiles: ["x.js"], retryDelayMs: 0 });
  assert.equal(out.paperId, "1706.03762");
  assert.equal(calls.filter((c) => c.kind === "probe").length, 4);
});

test("파일을 넣어도 파서가 등록되지 않으면 새로고침 안내와 함께 실패한다", async () => {
  const { api } = fakeScripting({ installed: false, installOnFiles: false });
  await assert.rejects(harvestWithScripting(api, 1, { extractorFiles: ["x.js"], retries: 2, retryDelayMs: 0 }), /새로고침/);
});

test("넣을 파일을 알 수 없으면 넣기를 시도하지 않고 새로고침 안내로 실패한다", async () => {
  const { api, calls } = fakeScripting({ installed: false });
  await assert.rejects(harvestWithScripting(api, 1), /새로고침/);
  assert.deepEqual(calls.map((c) => c.kind), ["probe"]);
});

test("파서는 실행됐지만 결과가 비어 있으면 그 이유를 따로 알린다", async () => {
  const { api } = fakeScripting({ installed: true, data: null });
  await assert.rejects(harvestWithScripting(api, 1), /파싱한 결과가 비어/);
});

test("탭에서 스크립트 실행 결과를 전혀 받지 못하면 권한 안내로 실패한다", async () => {
  const api: ScriptingApi = { async executeScript() { return undefined; } };
  await assert.rejects(harvestWithScripting(api, 1), /접근 권한/);
});

test("manifest에서 파서 스크립트 파일만 고른다", () => {
  const manifest = { content_scripts: [{ js: ["src/lib/hopper/arxiv/arxivDocumentExtractor.iife.js", "other.js"] }, {}] };
  assert.deepEqual(extractorFilesFromManifest(manifest), ["src/lib/hopper/arxiv/arxivDocumentExtractor.iife.js"]);
  assert.deepEqual(extractorFilesFromManifest(undefined), []);
});
