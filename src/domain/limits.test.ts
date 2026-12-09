import { describe, expect, it } from "vitest";
import {
  MAX_BODY_BYTES,
  MAX_CARD_BYTES,
  MAX_FEEDBACK_CURSORS,
  MAX_HOLD_CONNECTIONS,
  MAX_IDEMPOTENCY_ENTRIES,
  MAX_MARK_TEXT,
  MAX_SSE_FRAME_BYTES,
  MAX_STDIO_LINE_BYTES,
  MAX_TITLE_CHARS,
  MAX_VIDEO_ASSET_BYTES,
  MAX_WEBHOOKS_PER_BOARD,
  MAX_WEBHOOK_RESPONSE_BYTES,
  MAX_X_RESPONSE_BYTES,
  ASSET_ENVELOPE_BODY_LIMIT,
  PART_TEXT_CAP,
  SAFE_INLINE_ASSET_MIMES,
  DEFAULT_ASSET_BUDGET_BYTES,
  assetBodyLimit,
  assetExtensionForMime,
  assetMimeForFilename,
  mimeEssence,
  isSafeInlineMime,
} from "./limits.ts";

describe("domain/limits", () => {
  it("pins the edge ceilings from the API contract", () => {
    expect(MAX_BODY_BYTES).toBe(16_777_216);
    expect(MAX_VIDEO_ASSET_BYTES).toBe(67_108_864);
    expect(ASSET_ENVELOPE_BODY_LIMIT).toBe(90_527_062);
    expect(MAX_CARD_BYTES).toBe(2_097_152);
    expect(MAX_MARK_TEXT).toBe(8_000);
    expect(MAX_TITLE_CHARS).toBe(500);
    expect(PART_TEXT_CAP).toBe(8_000);
    expect(MAX_HOLD_CONNECTIONS).toBe(32);
    expect(MAX_WEBHOOKS_PER_BOARD).toBe(32);
    expect(MAX_FEEDBACK_CURSORS).toBe(256);
    expect(MAX_IDEMPOTENCY_ENTRIES).toBe(1_000);
    expect(MAX_STDIO_LINE_BYTES).toBe(4_194_304);
    expect(MAX_SSE_FRAME_BYTES).toBe(4_194_304);
    expect(MAX_WEBHOOK_RESPONSE_BYTES).toBe(65_536);
    expect(MAX_X_RESPONSE_BYTES).toBe(5_242_880);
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

  it("infers uploadable MIME types from file name extensions", () => {
    expect(assetMimeForFilename("chart.PNG")).toBe("image/png");
    expect(assetMimeForFilename("photo.jpg")).toBe("image/jpeg");
    expect(assetMimeForFilename("photo.jpeg")).toBe("image/jpeg");
    expect(assetMimeForFilename("trace.jsonl")).toBe("application/x-ndjson");
    expect(assetMimeForFilename("trace.ndjson")).toBe("application/x-ndjson");
    expect(assetMimeForFilename("dir.v2/report.pdf")).toBe("application/pdf");
    expect(assetMimeForFilename("clip.mov")).toBe("video/quicktime");
    expect(assetMimeForFilename("notes.txt")).toBe("text/plain");
    expect(assetMimeForFilename("page.html")).toBeNull();
    expect(assetMimeForFilename("png")).toBeNull();
    expect(assetMimeForFilename("README")).toBeNull();
  });

  it("strips parameters and case from media types", () => {
    expect(mimeEssence(" Text/CSV ;charset=utf-8")).toBe("text/csv");
    expect(mimeEssence("image/png;\n q=1")).toBe("image/png");
    expect(DEFAULT_ASSET_BUDGET_BYTES).toBe(536_870_912);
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
    expect(assetExtensionForMime("image/svg+xml")).toBe("svg");
    expect(assetExtensionForMime("Application/JSON; charset=utf-8")).toBe("json");
    expect(assetExtensionForMime("application/x-ndjson")).toBe("ndjson");
    expect(assetExtensionForMime("application/jsonl")).toBe("jsonl");
    expect(isSafeInlineMime("application/x-ndjson")).toBe(false);
    expect(isSafeInlineMime("application/jsonl")).toBe(false);
    expect(assetExtensionForMime("text/plain")).toBe("txt");
    expect(assetExtensionForMime("text/csv")).toBe("csv");
    expect(assetExtensionForMime("application/pdf")).toBe("pdf");
    expect(assetExtensionForMime("text/html")).toBeNull();
    expect(assetExtensionForMime("")).toBeNull();
    expect(assetBodyLimit("application/pdf")).toBe(MAX_BODY_BYTES);
    expect(assetBodyLimit("image/png")).toBe(MAX_BODY_BYTES);
    expect(assetBodyLimit("video/mp4")).toBe(MAX_VIDEO_ASSET_BYTES);
    expect(assetBodyLimit("video/quicktime")).toBe(MAX_VIDEO_ASSET_BYTES);
  });
});
