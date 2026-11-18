import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  Cooldown,
  DEFAULT_COOLDOWN_MS,
  MAX_COOLDOWN_MS,
  cooldownDurationMs,
  type CooldownStore,
} from "../src/lib/hopper/references/openAlexCooldown.ts";
import {
  OpenAlexFatalError,
  openAlexCooldown,
  searchWorksByTitle,
} from "../src/lib/hopper/references/openAlexClient.ts";

function fakeStore(): CooldownStore & { data: Map<string, number> } {
  const data = new Map<string, number>();
  return {
    data,
    async get(k) {
      return data.get(k);
    },
    async set(k, v) {
      data.set(k, v);
    },
    async remove(k) {
      data.delete(k);
    },
  };
}

test("쿨다운은 시작 후 기간 동안만 유효하고 저장소에 남는다", async () => {
  let now = 1_000;
  const store = fakeStore();
  const cd = new Cooldown(() => store, () => now);
  assert.equal(await cd.activeUntil(), 0);

  const until = await cd.start(5_000);
  assert.equal(until, 6_000);
  assert.equal(await cd.activeUntil(), 6_000);

  // 새 인스턴스(사이드패널 재시작)도 저장소 값으로 이어진다
  const reopened = new Cooldown(() => store, () => now);
  assert.equal(await reopened.activeUntil(), 6_000);

  now = 6_000;
  assert.equal(await reopened.activeUntil(), 0);
});

test("저장소가 없거나 실패하면 메모리 값으로 동작한다", async () => {
  let now = 0;
  const none = new Cooldown(() => null, () => now);
  await none.start(1_000);
  assert.equal(await none.activeUntil(), 1_000);

  const broken: CooldownStore = {
    async get() {
      throw new Error("x");
    },
    async set() {
      throw new Error("x");
    },
    async remove() {
      throw new Error("x");
    },
  };
  const cd = new Cooldown(() => broken, () => now);
  await cd.start(2_000);
  assert.equal(await cd.activeUntil(), 2_000);
  await cd.clear();
  assert.equal(await cd.activeUntil(), 0);
});

test("쿨다운 길이: Retry-After가 없거나 짧으면 기본값, 길면 그 값, 상한 적용", () => {
  assert.equal(cooldownDurationMs(NaN), DEFAULT_COOLDOWN_MS);
  assert.equal(cooldownDurationMs(2), DEFAULT_COOLDOWN_MS);
  assert.equal(cooldownDurationMs(2 * 3600), 2 * 3600 * 1000);
  assert.equal(cooldownDurationMs(10 * 24 * 3600), MAX_COOLDOWN_MS);
});

const realFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = realFetch;
  await openAlexCooldown.clear();
});

function stubFetch(responder: () => Response) {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return responder();
  }) as typeof fetch;
  return () => calls;
}

test("429(Retry-After가 길 때) 이후에는 네트워크 호출 없이 바로 실패한다", async () => {
  const calls = stubFetch(
    () => new Response("", { status: 429, headers: { "Retry-After": "3600" } })
  );

  await assert.rejects(() => searchWorksByTitle("Attention is all you need"), OpenAlexFatalError);
  assert.equal(calls(), 1);

  // 쿨다운 중에는 fetch를 다시 부르지 않는다
  await assert.rejects(
    () => searchWorksByTitle("Another paper title"),
    (e: unknown) => e instanceof OpenAlexFatalError && /쉬는 중/.test((e as Error).message)
  );
  assert.equal(calls(), 1);
});

test("쿨다운을 해제하면 다시 호출한다", async () => {
  stubFetch(() => new Response("", { status: 429, headers: { "Retry-After": "3600" } }));
  await assert.rejects(() => searchWorksByTitle("x"), OpenAlexFatalError);
  await openAlexCooldown.clear();

  const calls = stubFetch(
    () => new Response(JSON.stringify({ results: [] }), { status: 200 })
  );
  assert.deepEqual(await searchWorksByTitle("y"), []);
  assert.equal(calls(), 1);
});

test("429 외의 오류(5xx)는 쿨다운을 만들지 않는다", async () => {
  stubFetch(() => new Response("", { status: 500 }));
  await assert.rejects(() => searchWorksByTitle("x"), /응답 오류 \(500\)/);
  assert.equal(await openAlexCooldown.activeUntil(), 0);
});
