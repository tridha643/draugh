import { Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import {
  assetAddress,
  isAssetName,
  referencedAssetNames,
  selectEvictions,
  type AssetContent,
  type AssetUpload,
  type AssetView,
} from "../domain/assets.ts";
import { assetBodyLimit, assetExtensionForMime, mimeEssence } from "../domain/limits.ts";
import type { AssetStoreShape } from "../ports/assets.ts";
import { BadRequestError, PayloadTooLargeError, type InternalError, type NotFoundError } from "../ports/errors.ts";
import { requireScope } from "./feedback.ts";

export const SUPPORTED_ASSET_TYPES_MESSAGE =
  "upload a PNG, JPEG, GIF, WebP, AVIF image, an MP4, WebM, MOV video, or an SVG, JSON, NDJSON, text, CSV, PDF file";

export interface AssetPolicy {
  readonly store: AssetStoreShape;
  readonly budgetBytes: number;
  /** Every card body on every board; only read when an upload has to evict. */
  readonly cardContents: () => Effect.Effect<ReadonlyArray<string>, NotFoundError | InternalError>;
}

interface CheckedType {
  readonly contentType: string;
  readonly ext: string;
}

const checkUpload = (upload: AssetUpload): Effect.Effect<CheckedType, BadRequestError | PayloadTooLargeError> => {
  const contentType = mimeEssence(upload.contentType);
  const ext = assetExtensionForMime(contentType);
  if (ext === null) {
    return Effect.fail(
      new BadRequestError({
        message: SUPPORTED_ASSET_TYPES_MESSAGE,
        issues: [{ path: "contentType", message: `unsupported asset type '${contentType}'` }],
      }),
    );
  }
  if (upload.bytes.byteLength === 0)
    return Effect.fail(new BadRequestError({ message: "asset upload is empty", issues: [] }));
  const limit = assetBodyLimit(contentType);
  if (upload.bytes.byteLength > limit) {
    return Effect.fail(new PayloadTooLargeError({ message: `asset exceeds ${limit} bytes` }));
  }
  return Effect.succeed({ contentType, ext });
};

/** Evicts unreferenced assets, least recently served first, so `incoming` bytes fit the workspace budget. */
const makeRoom = Effect.fn(function* (incoming: number, policy: AssetPolicy) {
  const { store } = policy;
  const stored = yield* store.list();
  if (selectEvictions(stored, incoming, policy.budgetBytes, new Set())?.length === 0) return;
  // The first read may open every board, long enough for an agent to save a card. Decide from a second, quick one.
  yield* policy.cardContents();
  const referenced = referencedAssetNames(yield* policy.cardContents());
  const evict = selectEvictions(stored, incoming, policy.budgetBytes, referenced);
  if (evict === null) {
    return yield* new PayloadTooLargeError({
      message: `the workspace asset budget of ${policy.budgetBytes} bytes is held by assets cards still reference`,
    });
  }
  yield* Effect.forEach(evict, store.remove);
});

/** Content-addressed: re-uploading identical bytes only bumps the existing file's access time. */
export const uploadAsset = Effect.fn(function* (upload: AssetUpload, caller: Caller, policy: AssetPolicy) {
  yield* requireScope(caller, "write");
  const { contentType, ext } = yield* checkUpload(upload);
  const address = assetAddress(upload.bytes, ext);
  if (!(yield* policy.store.touch(address.name))) {
    yield* makeRoom(upload.bytes.byteLength, policy);
    yield* policy.store.write(address.name, upload.bytes);
  }
  const view: AssetView = {
    id: address.id,
    url: `/a/${address.name}`,
    contentType,
    bytes: upload.bytes.byteLength,
    sha256: address.sha256,
  };
  return view;
});

/** Bytes for `/a/:id`, bumping the LRU clock; names that could escape `assetsDir` are simply absent. */
export const readAsset = (store: AssetStoreShape, name: string): Effect.Effect<Uint8Array | null, InternalError> =>
  isAssetName(name) ? store.read(name) : Effect.succeed(null);

/** Streamable metadata + content for `/a/:id`; names that could escape `assetsDir` are simply absent. */
export const openAsset = (store: AssetStoreShape, name: string): Effect.Effect<AssetContent | null, InternalError> =>
  isAssetName(name) ? store.open(name) : Effect.succeed(null);
