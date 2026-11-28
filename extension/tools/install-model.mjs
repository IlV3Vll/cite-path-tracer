// 임베딩 모델 가중치를 확장 빌드에 포함시키기 위해 public/models/ 아래로 복사한다(D-12).
// 가중치는 저장소에 커밋하지 않는다(.gitignore). 사용법:
//   npm run model:install -- <원본 디렉터리>
// 원본 디렉터리에는 아래 5개 파일이 `config.json`, `onnx/model_quantized.onnx` 같은 상대 경로로 있어야 한다.
// 모든 파일의 SHA-256이 아래 값과 일치해야만 복사한다.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODEL_ID = "Xenova/multilingual-e5-small";

// 2026-11-16에 직접 계산한 값이다. 원본은 Hugging Face `Xenova/multilingual-e5-small`
// (원 모델 `intfloat/multilingual-e5-small`의 ONNX 변환본)이다. 라이선스는 아직 확인하지 못했다(docs/04 D-12).
const FILES = {
  "config.json": "cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1",
  "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
  "tokenizer_config.json": "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
  "special_tokens_map.json": "d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7",
  "onnx/model_quantized.onnx": "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
};

const source = process.argv[2];
if (!source) {
  console.error("사용법: npm run model:install -- <원본 디렉터리>");
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(here, "..", "public", "models", ...MODEL_ID.split("/"));

const sha256 = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");

// 하나라도 어긋나면 아무것도 복사하지 않는다.
for (const [name, expected] of Object.entries(FILES)) {
  const file = path.resolve(source, name);
  let actual;
  try {
    actual = await sha256(file);
  } catch (error) {
    console.error(`읽을 수 없음: ${file} (${error.code ?? error.message})`);
    process.exit(1);
  }
  if (actual !== expected) {
    console.error(`해시 불일치: ${name}\n  기대 ${expected}\n  실제 ${actual}`);
    process.exit(1);
  }
}

for (const name of Object.keys(FILES)) {
  const dest = path.join(target, name);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(path.resolve(source, name), dest);
  console.log(`복사: ${path.relative(process.cwd(), dest)}`);
}
console.log(`완료: ${Object.keys(FILES).length}개 파일 (${MODEL_ID})`);
