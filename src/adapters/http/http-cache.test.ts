import { createHash } from "node:crypto";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  compressCached,
  createLruCache,
  etagMatches,
  isCompressibleExt,
  preferredEncoding,
  strongEtag,
  type EncodedCache,
} from "./http-cache.ts";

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
  it("matches any listed tag with weak comparison (including weak target ETags), or *", () => {
    const etag = '"abc"';
    expect(etagMatches(null, etag)).toBe(false);
    expect(etagMatches('"abc"', etag)).toBe(true);
    expect(etagMatches('W/"abc"', etag)).toBe(true);
    expect(etagMatches('"x", W/"abc" ', etag)).toBe(true);
    expect(etagMatches("*", etag)).toBe(true);
    expect(etagMatches('"abd"', etag)).toBe(false);
    expect(etagMatches('X/"abc"', etag)).toBe(false);
    const weak = 'W/"100-12345"';
    expect(etagMatches('W/"100-12345"', weak)).toBe(true);
    expect(etagMatches('"100-12345"', weak)).toBe(true);
    expect(etagMatches('"other", W/"100-12345"', weak)).toBe(true);
    expect(etagMatches('"other", "100-12345"', weak)).toBe(true);
    expect(etagMatches('W/"100-99999"', weak)).toBe(false);
  });
});

describe("adapters/http/http-cache static compression", () => {
  it("flags compressible web asset extensions case-insensitively", () => {
    for (const ext of [".js", ".JS", ".css", ".html", ".svg", ".json"]) expect(isCompressibleExt(ext)).toBe(true);
    for (const ext of [".png", ".woff2", ".mp4", ".ico", ""]) expect(isCompressibleExt(ext)).toBe(false);
  });

  it("prefers br over gzip and ignores zero-quality or unknown tokens", () => {
    expect(preferredEncoding(null)).toBeNull();
    expect(preferredEncoding("gzip")).toBe("gzip");
    expect(preferredEncoding("br")).toBe("br");
    expect(preferredEncoding("gzip, deflate, br")).toBe("br");
    expect(preferredEncoding("br, gzip")).toBe("br");
    expect(preferredEncoding("gzip, deflate")).toBe("gzip");
    expect(preferredEncoding("GZIP")).toBe("gzip");
    expect(preferredEncoding("br;q=0, gzip;q=0.8")).toBe("gzip");
    expect(preferredEncoding("br; q=0.0, gzip; q=0")).toBeNull();
    expect(preferredEncoding("br;q=-0.5")).toBeNull();
    expect(preferredEncoding("br;q=bad")).toBeNull();
    expect(preferredEncoding("br;level=1")).toBe("br");
    expect(preferredEncoding("br;level=1;q=0, gzip")).toBe("gzip");
    expect(preferredEncoding("br;q=0.5")).toBe("br");
    expect(preferredEncoding("identity, deflate, x-gzip")).toBeNull();
  });

  it("compresses asynchronously and memoizes buffers independently per encoding", async () => {
    const raw = Buffer.from("export const desk = 'draugh';\n".repeat(40), "utf8");
    const encoded: EncodedCache = {};
    const [br1, br2] = await Promise.all([compressCached(raw, "br", encoded), compressCached(raw, "br", encoded)]);
    const [gz1, gz2] = await Promise.all([compressCached(raw, "gzip", encoded), compressCached(raw, "gzip", encoded)]);
    expect(br1).toBe(br2);
    expect(gz1).toBe(gz2);
    expect(br1.byteLength).toBeLessThan(raw.byteLength);
    expect(gz1.byteLength).toBeLessThan(raw.byteLength);
    expect(brotliDecompressSync(br1).equals(raw)).toBe(true);
    expect(gunzipSync(gz1).equals(raw)).toBe(true);
  });
});
