import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchWithRetry, retryDelay } from "./fetchWithRetry";

const reply = (status: number) => new Response("{}", { status });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = (fetcher: () => Promise<Response>, signal = new AbortController().signal) => {
  const asked: number[] = [];
  const from = Date.now();
  vi.stubGlobal("fetch", () => {
    asked.push(Date.now() - from);
    return fetcher();
  });
  return { asked, done: fetchWithRetry("/v1/cards/a", signal) };
};

it.each([408, 429, 500, 503])("asks again after a %i, each time later, then gives up", async (status) => {
  const { asked, done } = start(async () => reply(status));
  await vi.runAllTimersAsync();
  expect(await done).toBeNull();
  expect(asked).toEqual([0, 1_000, 5_000, 17_000]);
});

it("returns the first good answer once a dropped network is back", async () => {
  let failures = 2;
  const { asked, done } = start(async () => {
    if (failures-- > 0) throw new TypeError("offline");
    return reply(200);
  });
  await vi.runAllTimersAsync();
  expect((await done)?.status).toBe(200);
  expect(asked).toHaveLength(3);
});

it.each([401, 404, 499])("does not ask again after a %i, which will not change", async (status) => {
  const { asked, done } = start(async () => reply(status));
  expect(await done).toBeNull();
  expect(asked).toEqual([0]);
});

it("stops asking once the Card is gone", async () => {
  const controller = new AbortController();
  const { asked, done } = start(async () => {
    controller.abort();
    return reply(500);
  }, controller.signal);
  expect(await done).toBeNull();
  await vi.runAllTimersAsync();
  expect(asked).toEqual([0]);
});

it("spreads Cards that failed together over a window that grows with each failure", () => {
  const spread = (random: number) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    return [1, 2, 3, 4].map(retryDelay);
  };
  expect(spread(0)).toEqual([1_000, 4_000, 12_000, undefined]);
  expect(spread(0.5)).toEqual([1_500, 6_000, 18_000, undefined]);
});
