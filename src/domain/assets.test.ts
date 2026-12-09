import { describe, expect, it } from "vitest";
import {
  assetAddress,
  decodeBase64,
  isAssetName,
  referencedAssetNames,
  selectEvictions,
  uploadFromEnvelope,
  type StoredAsset,
} from "./assets.ts";

const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
const text = (bytes: Uint8Array | null): string | null => (bytes === null ? null : Buffer.from(bytes).toString("utf8"));

describe("domain/assets", () => {
  it("accepts content hashes, legacy UUIDs, and capture names but nothing that could leave assetsDir", () => {
    expect(isAssetName(`${HELLO_SHA256.slice(0, 32)}.png`)).toBe(true);
    expect(isAssetName("0f8e2d4c-1b2a-4c3d-9e8f-0a1b2c3d4e5f.mp4")).toBe(true);
    expect(isAssetName("x-111_2x")).toBe(true);
    expect(isAssetName(`a${"b".repeat(127)}.png`)).toBe(true);
    expect(isAssetName(`a${"b".repeat(128)}.png`)).toBe(false);
    expect(isAssetName("../secret.png")).toBe(false);
    expect(isAssetName(".hidden")).toBe(false);
    expect(isAssetName("a.png.exe9")).toBe(false);
    expect(isAssetName("a.toolong12")).toBe(false);
    expect(isAssetName("prefix a.png")).toBe(false);
    expect(isAssetName("a.png suffix")).toBe(false);
  });

  it("addresses bytes by a 32-hex-digit SHA-256 prefix plus the type's extension", () => {
    expect(assetAddress(Buffer.from("hello"), "png")).toEqual({
      id: HELLO_SHA256.slice(0, 32),
      name: `${HELLO_SHA256.slice(0, 32)}.png`,
      sha256: HELLO_SHA256,
    });
  });

  it("decodes strict base64, ignoring whitespace", () => {
    expect(text(decodeBase64("aGk="))).toBe("hi");
    expect(text(decodeBase64(" aG\nk= "))).toBe("hi");
    expect(text(decodeBase64("aGVsbG8gd29ybGQh"))).toBe("hello world!");
    expect(text(decodeBase64("aA=="))).toBe("h");
    expect(text(decodeBase64("+/+/"))).toBe(text(Buffer.from([251, 255, 191])));
    expect(decodeBase64("")?.byteLength).toBe(0);
    expect(decodeBase64("aGk")).toBeNull();
    expect(decodeBase64("aG=k")).toBeNull();
    expect(decodeBase64("a===")).toBeNull();
    expect(decodeBase64("@@@@")).toBeNull();
    expect(decodeBase64("x aGk=")).toBeNull();
    expect(decodeBase64("aGk=x")).toBeNull();
  });

  it("finds every /a/<name> a card body points at", () => {
    expect(
      referencedAssetNames([
        '<img src="/a/abc.png"><video src="http://h:4242/a/clip.MP4?t=1">',
        '{"url":"/a/0f8e-legacy.jpeg","w":1}',
        "see /b/not-an-asset.png and /a/",
      ]),
    ).toEqual(new Set(["abc.png", "clip.mp4", "0f8e-legacy.jpeg"]));
    expect(referencedAssetNames([])).toEqual(new Set());
    expect(referencedAssetNames(['{"assetUrl":"\\/a\\/abc.json"}', "/a/DEF.PNG"])).toEqual(
      new Set(["abc.json", "def.png"]),
    );
  });

  it("uses the envelope's type, else the filename's extension, else none", () => {
    expect(uploadFromEnvelope({ dataBase64: "aGk=", contentType: "text/csv", filename: "x.png" })).toEqual({
      contentType: "text/csv",
      bytes: Buffer.from("hi"),
    });
    expect(uploadFromEnvelope({ dataBase64: "aGk=", filename: "x.png" })?.contentType).toBe("image/png");
    expect(uploadFromEnvelope({ dataBase64: "aGk=", filename: "README" })?.contentType).toBe("");
    expect(uploadFromEnvelope({ dataBase64: "aGk=" })?.contentType).toBe("");
    expect(uploadFromEnvelope({ dataBase64: "a", contentType: "image/png" })).toBeNull();
  });
});

describe("domain/assets selectEvictions", () => {
  const stored: ReadonlyArray<StoredAsset> = [
    { name: "new.png", bytes: 4, accessedMs: 30 },
    { name: "old.png", bytes: 4, accessedMs: 10 },
    { name: "mid.png", bytes: 4, accessedMs: 20 },
  ];

  it("evicts nothing while the upload fits, up to the exact budget", () => {
    expect(selectEvictions(stored, 3, 15, new Set())).toEqual([]);
    expect(selectEvictions(stored, 0, 12, new Set())).toEqual([]);
    expect(selectEvictions([], 5, 5, new Set())).toEqual([]);
  });

  it("evicts least recently served first, stopping once the upload fits", () => {
    expect(selectEvictions(stored, 4, 12, new Set())).toEqual(["old.png"]);
    expect(selectEvictions(stored, 1, 8, new Set())).toEqual(["old.png", "mid.png"]);
    expect(selectEvictions(stored, 12, 12, new Set())).toEqual(["old.png", "mid.png", "new.png"]);
  });

  it("never evicts referenced assets, and gives up when only they would make room", () => {
    expect(selectEvictions(stored, 4, 12, new Set(["old.png"]))).toEqual(["mid.png"]);
    expect(selectEvictions(stored, 9, 12, new Set(["old.png"]))).toBeNull();
    expect(selectEvictions(stored, 13, 12, new Set())).toBeNull();
    const legacy = [{ name: "Old.PNG", bytes: 4, accessedMs: 10 }, ...stored.slice(0, 1)];
    expect(selectEvictions(legacy, 4, 8, new Set(["old.png"]))).toEqual(["new.png"]);
  });
});
