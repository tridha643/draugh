import { describe, expect, it } from "vitest";
import {
  MAX_BODY_BYTES,
  MAX_CARD_BYTES,
  MAX_HOLD_CONNECTIONS,
  MAX_MARK_TEXT,
  MAX_TITLE_CHARS,
  PART_TEXT_CAP,
  SAFE_INLINE_ASSET_MIMES,
  isSafeInlineMime,
} from "./limits.ts";

describe("domain/limits", () => {
  it("pins the edge ceilings from the API contract", () => {
    expect(MAX_BODY_BYTES).toBe(16_777_216);
    expect(MAX_CARD_BYTES).toBe(2_097_152);
    expect(MAX_MARK_TEXT).toBe(8_000);
    expect(MAX_TITLE_CHARS).toBe(500);
    expect(PART_TEXT_CAP).toBe(8_000);
    expect(MAX_HOLD_CONNECTIONS).toBe(32);
    expect([...SAFE_INLINE_ASSET_MIMES]).toEqual(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
  });

  it("serves only raster images inline, ignoring case and parameters", () => {
    expect(isSafeInlineMime("image/png")).toBe(true);
    expect(isSafeInlineMime(" IMAGE/WEBP ; q=1")).toBe(true);
    expect(isSafeInlineMime("image/avif")).toBe(true);
    expect(isSafeInlineMime("image/svg+xml")).toBe(false);
    expect(isSafeInlineMime("text/html; charset=utf-8")).toBe(false);
    expect(isSafeInlineMime("application/json")).toBe(false);
    expect(isSafeInlineMime("")).toBe(false);
    expect(isSafeInlineMime("image/gif;\n charset=x")).toBe(true);
    expect(isSafeInlineMime("text/plain;image/png")).toBe(false);
  });
});
