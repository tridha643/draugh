import { describe, expect, it } from "vitest";
import { createLruCache } from "./http-cache.ts";
import { BODY_CACHE_LIMITS } from "./sandbox-render-cache.ts";

describe("adapters/http/sandbox-render-cache", () => {
  it("holds 16 MiB of card bodies, then drops the oldest", () => {
    const halfFull = "x".repeat(8 * 1024 * 1024);
    const bodies = createLruCache<string, string>(BODY_CACHE_LIMITS, (html) => Buffer.byteLength(html));
    bodies.set("oldest", halfFull);
    bodies.set("newer", halfFull);
    expect(bodies.get("oldest")).toBe(halfFull);
    bodies.set("tiny", "x");
    expect(bodies.get("newer")).toBeUndefined();
    expect(bodies.get("oldest")).toBe(halfFull);
  });
});
