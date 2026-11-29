/**
 * 저장된 arXiv HTML을 제품 파서로 파싱해 .work/parsed/<key>.json 으로 쓴다.
 *   PUPPETEER_DIR=<puppeteer-core가 설치된 디렉터리> node ../common/scripts/parse_html.mjs <htmlDir> [outDir]
 * 요구: puppeteer-core(저장소 의존성 아님, 로컬 설치), Chrome(CHROME 환경변수, 기본 /usr/bin/google-chrome),
 *       .work/extractor/extractor.js (vite.extractor.config.js로 빌드).
 *
 * 하네스 보정: 저장된 페이지의 인용 링크는 https://arxiv.org/html/<id>#bib.bibN 절대 경로다. 파서는 출처가 다른 링크를
 * 건너뛰므로(file://로 열면 인용이 0개), 파싱 전에 같은 문서 앵커(#bib.bibN)로 바꾼다. 제품 코드는 바꾸지 않는다.
 * 실제 arxiv.org 페이지에서는 이 보정이 필요 없다.
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL("../" + p, import.meta.url)); // 실험 폴더 기준(scripts/의 상위)
const dir = process.argv[2];
const out = process.argv[3] ?? here(".work/parsed");
if (!dir) { console.error("usage: node ../common/scripts/parse_html.mjs <htmlDir> [outDir]"); process.exit(1); }
mkdirSync(out, { recursive: true });
const puppeteer = createRequire(join(process.env.PUPPETEER_DIR ?? process.cwd(), "x.js"))("puppeteer-core");
const ext = readFileSync(process.env.EXTRACTOR ?? here(".work/extractor/extractor.js"), "utf8");
const corpus = JSON.parse(readFileSync(here("data/corpus.json"), "utf8")).papers;
const norm = (t) => t.toLowerCase().replace(/[^a-z]/g, "");

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
for (const f of readdirSync(dir).filter((x) => x.endsWith(".html"))) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", (r) => (r.url().startsWith("file:") && r.url().endsWith(".html") ? r.continue() : r.abort()));
  await page.goto(pathToFileURL(join(dir, f)).href, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.querySelectorAll('a[href*="#"]').forEach((a) => {
    const h = a.getAttribute("href");
    if (/^https?:\/\/arxiv\.org\/html\//.test(h)) a.setAttribute("href", h.slice(h.indexOf("#")));
  }));
  await page.evaluate(ext);
  const res = await page.evaluate(() => globalThis.__citationTrailArxivExtractor());
  await page.close();
  const t = norm(res.title);
  const hit = corpus.find((c) => t.startsWith(c.titlePrefix));
  if (!hit) { console.error("corpus.json에 없는 논문, 건너뜀:", f, "|", res.title.slice(0, 60)); continue; }
  writeFileSync(join(out, `${hit.key}.json`), JSON.stringify(res));
  const refs = Object.values(res.references);
  console.log(hit.key.padEnd(8), "chunks", res.sections.reduce((a, s) => a + s.paragraphs.length, 0), "| 표", res.diagnostics.tableChunks, "| 참고문헌", refs.length, "| arXiv ID", refs.filter((r) => r.arxivId).length, "| 인용 링크", res.citations.length, "| 오류", res.diagnostics.errors.length);
}
await browser.close();
