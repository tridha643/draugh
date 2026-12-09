import { describe, expect, it } from "vitest";
import {
  MAX_BODY_BYTES,
  MAX_CARD_BYTES,
  MAX_HOLD_CONNECTIONS,
  MAX_MARK_TEXT,
  MAX_TITLE_CHARS,
  MAX_VIDEO_ASSET_BYTES,
  PART_TEXT_CAP,
  SAFE_INLINE_ASSET_MIMES,
  assetBodyLimit,
  assetExtensionForMime,
  isSafeInlineMime,
} from "./limits.ts";

describe("domain/limits", () => {
  it("pins the edge ceilings from the API contract", () => {
    expect(MAX_BODY_BYTES).toBe(16_777_216);
    expect(MAX_VIDEO_ASSET_BYTES).toBe(67_108_864);
    expect(MAX_CARD_BYTES).toBe(2_097_152);
    expect(MAX_MARK_TEXT).toBe(8_000);
    expect(MAX_TITLE_CHARS).toBe(500);
    expect(PART_TEXT_CAP).toBe(8_000);
    expect(MAX_HOLD_CONNECTIONS).toBe(32);
    expect([...SAFE_INLINE_ASSET_MIMES]).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "image/avif",
      "video/mp4",
      "video/webm",
      "video/quicktime",
    ]);
  });

  it("serves only raster images and web videos inline, ignoring case and parameters", () => {
    expect(isSafeInlineMime("image/png")).toBe(true);
    expect(isSafeInlineMime(" IMAGE/WEBP ; q=1")).toBe(true);
    expect(isSafeInlineMime("image/avif")).toBe(true);
    expect(isSafeInlineMime("video/mp4")).toBe(true);
    expect(isSafeInlineMime(" VIDEO/WEBM ; codecs=vp9")).toBe(true);
    expect(isSafeInlineMime("video/quicktime")).toBe(true);
    expect(isSafeInlineMime("image/svg+xml")).toBe(false);
    expect(isSafeInlineMime("text/html; charset=utf-8")).toBe(false);
    expect(isSafeInlineMime("application/json")).toBe(false);
    expect(isSafeInlineMime("")).toBe(false);
    expect(isSafeInlineMime("image/gif;\n charset=x")).toBe(true);
    expect(isSafeInlineMime("text/plain;image/png")).toBe(false);
  });

  it("maps supported asset MIME types to extensions and body limits", () => {
    expect(assetExtensionForMime("image/png")).toBe("png");
    expect(assetExtensionForMime("image/jpeg")).toBe("jpeg");
    expect(assetExtensionForMime("image/gif")).toBe("gif");
    expect(assetExtensionForMime("image/webp")).toBe("webp");
    expect(assetExtensionForMime("image/avif")).toBe("avif");
    expect(assetExtensionForMime("video/mp4; codecs=avc1")).toBe("mp4");
    expect(assetExtensionForMime("video/webm")).toBe("webm");
    expect(assetExtensionForMime("video/quicktime")).toBe("mov");
    expect(assetExtensionForMime("application/json; charset=utf-8")).toBe("json");
    expect(assetExtensionForMime("application/x-ndjson")).toBe("jsonl");
    expect(assetExtensionForMime("application/jsonl")).toBe("jsonl");
    expect(isSafeInlineMime("application/x-ndjson")).toBe(false);
    expect(isSafeInlineMime("application/jsonl")).toBe(false);
    expect(assetExtensionForMime("image/svg+xml")).toBeNull();
    expect(assetBodyLimit("image/png")).toBe(MAX_BODY_BYTES);
    expect(assetBodyLimit("video/mp4")).toBe(MAX_VIDEO_ASSET_BYTES);
    expect(assetBodyLimit("video/quicktime")).toBe(MAX_VIDEO_ASSET_BYTES);
  });
});
