// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reloadOnStaleBuild } from "./staleBuild";

const missingFile = () => window.dispatchEvent(new Event("vite:preloadError"));

beforeEach(() => vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => vi.useRealTimers());

it("reloads a tab whose files a deploy replaced, without looping when the file stays missing", () => {
  const reload = vi.fn();
  reloadOnStaleBuild(reload);
  missingFile();
  missingFile();
  expect(reload).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(10_000);
  missingFile();
  expect(reload).toHaveBeenCalledTimes(2);
});
