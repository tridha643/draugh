import { createHash } from "node:crypto";
import { Schema } from "effect";
import { assetMimeForFilename } from "./limits.ts";

/** Hex digits of the SHA-256 digest kept in an asset id: 128 bits, so distinct bytes never share a URL. */
const ASSET_ID_HEX_DIGITS = 32;

/** `<id>.<ext>` file names under `assetsDir`: content hashes, legacy UUIDs, and X screenshot names. */
const ASSET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,127}(?:\.[a-z0-9]{1,8})?$/i;
const ASSET_REF_RE = /\/a\/([a-z0-9][a-z0-9_-]{0,127}(?:\.[a-z0-9]{1,8})?)/gi;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const WHITESPACE_RE = /\s+/g;

export const isAssetName = (name: string): boolean => ASSET_NAME_RE.test(name);

/** Bytes to store, already decoded from a raw body or a base64 envelope. */
export interface AssetUpload {
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/** `POST /v1/assets` JSON envelope and `upload_asset` arguments: base64 bytes plus their type. */
export const UploadAssetRequest = Schema.Struct({
  contentType: Schema.optionalKey(Schema.String),
  dataBase64: Schema.String,
  filename: Schema.optionalKey(Schema.String),
});

export interface AssetView {
  readonly id: string;
  /** Root-relative `/a/<id>.<ext>`; prefix it with the server origin to fetch the bytes. */
  readonly url: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface AssetAddress {
  readonly id: string;
  readonly name: string;
  readonly sha256: string;
}

/** Content-addressed: identical bytes of one type always land at the same `/a/<id>.<ext>`, so agents can precompute it. */
export const assetAddress = (bytes: Uint8Array, ext: string): AssetAddress => {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = sha256.slice(0, ASSET_ID_HEX_DIGITS);
  return { id, name: `${id}.${ext}`, sha256 };
};

/** Strict base64 (whitespace ignored); `null` for anything `Buffer.from` would silently mangle. */
export const decodeBase64 = (text: string): Uint8Array | null => {
  const compact = text.replace(WHITESPACE_RE, "");
  return compact.length % 4 === 0 && BASE64_RE.test(compact) ? Buffer.from(compact, "base64") : null;
};

/** A JSON string may escape `/` as `\/`, so `"\/a\/<name>"` still points at `/a/<name>`. */
const JSON_ESCAPED_SLASH_RE = /\\\//g;

/**
 * Every `/a/<name>` a card body points at, lowercased: a JSON body may spell the path `\/a\/<name>`, and a
 * case-insensitive disk serves `/a/<NAME>` too.
 */
export const referencedAssetNames = (texts: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(
    texts.flatMap((text) =>
      [...text.replace(JSON_ESCAPED_SLASH_RE, "/").matchAll(ASSET_REF_RE)].flatMap((match) =>
        match.slice(1).map((name) => name.toLowerCase()),
      ),
    ),
  );

/** Inclusive byte range for partial `/a/:id` responses. */
export interface AssetByteRange {
  readonly start: number;
  readonly end: number;
}

/** Metadata and lazy byte source for serving `/a/:id` without buffering large files in memory. */
export interface AssetContent {
  readonly size: number;
  readonly etag: string;
  readonly stream: (range?: AssetByteRange) => NodeJS.ReadableStream;
}

/** One file under `assetsDir`; `accessedMs` is bumped whenever `/a/:id` serves it. */
export interface StoredAsset {
  readonly name: string;
  readonly bytes: number;
  readonly accessedMs: number;
}

/**
 * Unreferenced assets, least recently served first, until `incoming` more bytes fit in `budget`.
 * Referenced assets (matched case-insensitively, as `referencedAssetNames` lowercases) are never evicted; `null` means even evicting every unreferenced one is not enough.
 */
export const selectEvictions = (
  stored: ReadonlyArray<StoredAsset>,
  incoming: number,
  budget: number,
  referenced: ReadonlySet<string>,
): ReadonlyArray<string> | null => {
  let total = incoming + stored.reduce((sum, asset) => sum + asset.bytes, 0);
  const evict: Array<string> = [];
  const candidates = stored
    .filter((asset) => !referenced.has(asset.name.toLowerCase()))
    .toSorted((a, b) => a.accessedMs - b.accessedMs);
  for (const asset of candidates) {
    if (total <= budget) break;
    evict.push(asset.name);
    total -= asset.bytes;
  }
  return total <= budget ? evict : null;
};

/** Base64 envelope to bytes; the type falls back to the filename's extension. `null` for malformed base64. */
export const uploadFromEnvelope = (req: typeof UploadAssetRequest.Type): AssetUpload | null => {
  const bytes = decodeBase64(req.dataBase64);
  const fromName = req.filename === undefined ? null : assetMimeForFilename(req.filename);
  return bytes === null ? null : { contentType: req.contentType ?? fromName ?? "", bytes };
};
