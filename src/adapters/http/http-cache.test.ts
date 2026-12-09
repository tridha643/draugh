import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLruCache, etagMatches, strongEtag } from "./http-cache.ts";

const sized = (maxEntries: number, maxBytes: number) =>
  createLruCache<string, string>({ maxEntries, maxBytes }, (value) => value.length);

const keys = (cache: ReturnType<typeof sized>, all: ReadonlyArray<string>): Array<string> =>
  all.filter((key) => cache.get(key) !== undefined);

describe("adapters/http/http-cache createLruCache", () => {
  it("returns stored values and misses unknown keys", () => {
    const cache = sized(4, 100);
    expect(cache.get("a")).toBeUndefined();
    cache.set("a", "alpha");
    expect(cache.get("a")).toBe("alpha");
    cache.set("a", "again");
    expect(cache.get("a")).toBe("again");
  });

  it("keeps exactly maxEntries and evicts the least recently used", () => {
    const cache = sized(2, 100);
    cache.set("a", "1");
    cache.set("b", "2");
    expect(keys(cache, ["a", "b"])).toEqual(["a", "b"]);
    cache.get("a");
    cache.set("c", "3");
    expect(keys(cache, ["a", "b", "c"])).toEqual(["a", "c"]);
  });

  it("keeps exactly maxBytes, evicts oldest past it, and skips values larger than the budget", () => {
    const cache = sized(10, 6);
    cache.set("a", "aaa");
    cache.set("b", "bbb");
    expect(keys(cache, ["a", "b"])).toEqual(["a", "b"]);
    cache.set("c", "c");
    expect(keys(cache, ["a", "b", "c"])).toEqual(["b", "c"]);
    cache.set("whole", "123456");
    expect(keys(cache, ["b", "c", "whole"])).toEqual(["whole"]);
    cache.set("huge", "1234567");
    expect(keys(cache, ["whole", "huge"])).toEqual(["whole"]);
  });

  it("frees a replaced value's bytes and drops the key when its replacement is too large", () => {
    const cache = sized(10, 6);
    cache.set("a", "aaaaa");
    cache.set("a", "a");
    cache.set("b", "bbbbb");
    expect(keys(cache, ["a", "b"])).toEqual(["a", "b"]);
    cache.set("b", "1234567");
    expect(keys(cache, ["a", "b"])).toEqual(["a"]);
    cache.set("c", "ccccc");
    expect(keys(cache, ["a", "c"])).toEqual(["a", "c"]);
  });
});

describe("adapters/http/http-cache strongEtag", () => {
  it("quotes a 22-char base64url SHA-256 prefix of the exact bytes", () => {
    const body = Buffer.from("hello", "utf8");
    const digest = createHash("sha256").update(body).digest("base64url");
    expect(strongEtag(body)).toBe(`"${digest.slice(0, 22)}"`);
    expect(strongEtag(Buffer.from("hello!", "utf8"))).not.toBe(strongEtag(body));
  });
});

describe("adapters/http/http-cache etagMatches", () => {
  it("matches any listed tag with weak comparison, or *", () => {
    const etag = '"abc"';
    expect(etagMatches(null, etag)).toBe(false);
    expect(etagMatches('"abc"', etag)).toBe(true);
    expect(etagMatches('W/"abc"', etag)).toBe(true);
    expect(etagMatches('"x", W/"abc" ', etag)).toBe(true);
    expect(etagMatches("*", etag)).toBe(true);
    expect(etagMatches('"abd"', etag)).toBe(false);
    expect(etagMatches('X/"abc"', etag)).toBe(false);
  });
});
