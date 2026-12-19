import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, iid, makeFakeAssetStore } from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { assetAddress } from "../domain/assets.ts";
import { MAX_BODY_BYTES, MAX_VIDEO_ASSET_BYTES } from "../domain/limits.ts";
import { SUPPORTED_ASSET_TYPES_MESSAGE, openAsset, readAsset, uploadAsset, type AssetPolicy } from "./assets.ts";

const reader: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
const bytes = (text: string): Uint8Array => Buffer.from(text);
const nameOf = (text: string, ext: string): string => assetAddress(bytes(text), ext).name;

const harness = (
  budgetBytes = 1024,
  contents: ReadonlyArray<string> = [],
  seed: Parameters<typeof makeFakeAssetStore>[0] = [],
) => {
  const assets = makeFakeAssetStore(seed);
  const scans = { count: 0 };
  const policy: AssetPolicy = {
    store: assets.shape,
    budgetBytes,
    cardContents: () =>
      Effect.sync(() => {
        scans.count += 1;
        return contents;
      }),
  };
  const upload = (contentType: string, data: Uint8Array, caller: Caller = agentCaller) =>
    Effect.runPromise(uploadAsset({ contentType, bytes: data }, caller, policy));
  const fail = (contentType: string, data: Uint8Array, caller: Caller = agentCaller) =>
    Effect.runPromise(Effect.flip(uploadAsset({ contentType, bytes: data }, caller, policy)));
  return { assets, scans, upload, fail };
};

describe("control/assets uploadAsset", () => {
  it("stores bytes under their content address and reports the asset view", async () => {
    const { assets, upload } = harness();
    const address = assetAddress(bytes("png!"), "png");
    expect(await upload("Image/PNG; charset=binary", bytes("png!"))).toEqual({
      id: address.id,
      url: `/a/${address.name}`,
      contentType: "image/png",
      bytes: 4,
      sha256: address.sha256,
    });
    expect([...assets.files.keys()]).toEqual([address.name]);
  });

  it("only touches the existing file when identical bytes are uploaded again", async () => {
    const { assets, scans, upload } = harness(4);
    const first = await upload("text/plain", bytes("same"));
    const before = assets.files.get(nameOf("same", "txt"))?.accessedMs ?? 0;
    expect(await upload("text/plain", bytes("same"))).toEqual(first);
    expect(assets.files.get(nameOf("same", "txt"))?.accessedMs).toBeGreaterThan(before);
    expect(assets.files.size).toBe(1);
    expect(scans.count).toBe(0);
  });

  it("requires the write scope and a supported, non-empty, in-limit body", async () => {
    const { assets, fail } = harness();
    expect(await fail("image/png", bytes("x"), reader)).toMatchObject({ _tag: "ForbiddenError" });
    expect(await fail("Text/HTML; charset=utf-8", bytes("<p>"))).toEqual(
      expect.objectContaining({
        _tag: "BadRequestError",
        message: SUPPORTED_ASSET_TYPES_MESSAGE,
        issues: [{ path: "contentType", message: "unsupported asset type 'text/html'" }],
      }),
    );
    expect(await fail("image/png", new Uint8Array(0))).toMatchObject({
      _tag: "BadRequestError",
      message: "asset upload is empty",
      issues: [],
    });
    expect(await fail("image/png", new Uint8Array(MAX_BODY_BYTES + 1))).toMatchObject({
      _tag: "PayloadTooLargeError",
      message: `asset exceeds ${MAX_BODY_BYTES} bytes`,
    });
    expect(await fail("video/mp4", new Uint8Array(MAX_VIDEO_ASSET_BYTES + 1))).toMatchObject({
      message: `asset exceeds ${MAX_VIDEO_ASSET_BYTES} bytes`,
    });
    expect(assets.files.size).toBe(0);
  });

  it("accepts a body exactly at its type's ceiling", async () => {
    const { upload } = harness(MAX_VIDEO_ASSET_BYTES);
    expect((await upload("video/mp4", new Uint8Array(MAX_BODY_BYTES + 1))).bytes).toBe(MAX_BODY_BYTES + 1);
    expect((await upload("image/png", new Uint8Array(MAX_BODY_BYTES))).bytes).toBe(MAX_BODY_BYTES);
  });

  it("scans card bodies only when the upload would overflow the budget", async () => {
    const { scans, upload } = harness(8);
    await upload("text/plain", bytes("aaaa"));
    await upload("text/plain", bytes("bbbb"));
    expect(scans.count).toBe(0);
    await upload("text/plain", bytes("cccc"));
    expect(scans.count).toBe(2);
  });

  it("evicts unreferenced assets least recently served first and keeps referenced ones", async () => {
    const referenced = nameOf("keep", "txt");
    const { assets, upload } = harness(
      12,
      [`<img src="/a/${referenced}">`],
      [
        [referenced, bytes("keep"), 1],
        [nameOf("oldr", "txt"), bytes("oldr"), 2],
        [nameOf("newr", "txt"), bytes("newr"), 3],
      ],
    );
    await upload("text/plain", bytes("next"));
    expect([...assets.files.keys()].toSorted()).toEqual(
      [referenced, nameOf("newr", "txt"), nameOf("next", "txt")].toSorted(),
    );
  });

  it("keeps an asset that a card starts using while the boards are read", async () => {
    const [used, unused] = [nameOf("used", "txt"), nameOf("idle", "txt")];
    const assets = makeFakeAssetStore([
      [used, bytes("used"), 1],
      [unused, bytes("idle"), 2],
    ]);
    const reads = [[], [`/a/${used}`]];
    const policy = {
      store: assets.shape,
      budgetBytes: 8,
      cardContents: () => Effect.sync(() => reads.shift() ?? []),
    };
    await Effect.runPromise(uploadAsset({ contentType: "text/plain", bytes: bytes("next") }, agentCaller, policy));
    expect([...assets.files.keys()].toSorted()).toEqual([used, nameOf("next", "txt")].toSorted());
  });

  it("refuses an upload that only evicting referenced assets would fit", async () => {
    const referenced = nameOf("keep", "txt");
    const { assets, fail } = harness(6, [`/a/${referenced}`], [[referenced, bytes("keep"), 1]]);
    expect(await fail("text/plain", bytes("next"))).toMatchObject({
      _tag: "PayloadTooLargeError",
      message: "the workspace asset budget of 6 bytes is held by assets cards still reference",
    });
    expect([...assets.files.keys()]).toEqual([referenced]);
  });
});

describe("control/assets readAsset", () => {
  it("reads valid names, bumping their access time, and treats unsafe names as absent", async () => {
    const assets = makeFakeAssetStore([
      ["a.png", bytes("png"), 1],
      ["../a.png", bytes("escaped"), 1],
    ]);
    expect(await Effect.runPromise(readAsset(assets.shape, "a.png"))).toEqual(bytes("png"));
    expect(assets.files.get("a.png")?.accessedMs).toBe(2);
    expect(await Effect.runPromise(readAsset(assets.shape, "missing.png"))).toBeNull();
    expect(await Effect.runPromise(readAsset(assets.shape, "../a.png"))).toBeNull();
    expect(assets.clock.now).toBe(2);

    const opened = await Effect.runPromise(openAsset(assets.shape, "a.png"));
    expect(opened?.size).toBe(3);
    expect(opened?.etag).toBe('"a.png-3"');
    expect(await Effect.runPromise(openAsset(assets.shape, "../a.png"))).toBeNull();
  });
});
