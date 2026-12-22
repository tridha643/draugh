import { createHash } from "node:crypto";
import { Schema } from "effect";
import { assetMimeForFilename } from "./limits.ts";

const ASSET_ID_HEX_DIGITS = 32;

const ASSET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,127}(?:\.[a-z0-9]{1,8})?$/i;
const ASSET_REF_RE = /\/a\/([a-z0-9][a-z0-9_-]{0,127}(?:\.[a-z0-9]{1,8})?)/gi;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const WHITESPACE_RE = /\s+/g;

export const isAssetName = (name: string): boolean => ASSET_NAME_RE.test(name);

export interface AssetUpload {
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export const UploadAssetRequest = Schema.Struct({
  contentType: Schema.optionalKey(Schema.String),
  dataBase64: Schema.String,
  filename: Schema.optionalKey(Schema.String),
});

export interface AssetView {
  readonly id: string;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface AssetAddress {
  readonly id: string;
  readonly name: string;
  readonly sha256: string;
}

export const assetAddress = (bytes: Uint8Array, ext: string): AssetAddress => {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = sha256.slice(0, ASSET_ID_HEX_DIGITS);
  return { id, name: `${id}.${ext}`, sha256 };
};

export const decodeBase64 = (text: string): Uint8Array | null => {
  const compact = text.replace(WHITESPACE_RE, "");
  return compact.length % 4 === 0 && BASE64_RE.test(compact) ? Buffer.from(compact, "base64") : null;
};

const JSON_ESCAPED_SLASH_RE = /\\\//g;

// why: JSON may spell the path `\/a\/<name>` and a disk may ignore case, so missing a spelling evicts a file in use.
export const referencedAssetNames = (texts: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(
    texts.flatMap((text) =>
      [...text.replace(JSON_ESCAPED_SLASH_RE, "/").matchAll(ASSET_REF_RE)].flatMap((match) =>
        match.slice(1).map((name) => name.toLowerCase()),
      ),
    ),
  );

export interface AssetByteRange {
  readonly start: number;
  readonly end: number;
}

export interface AssetContent {
  readonly size: number;
  readonly etag: string;
  readonly stream: (range?: AssetByteRange) => NodeJS.ReadableStream;
}

export interface StoredAsset {
  readonly name: string;
  readonly bytes: number;
  readonly accessedMs: number;
}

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

export const uploadFromEnvelope = (req: typeof UploadAssetRequest.Type): AssetUpload | null => {
  const bytes = decodeBase64(req.dataBase64);
  const fromName = req.filename === undefined ? null : assetMimeForFilename(req.filename);
  return bytes === null ? null : { contentType: req.contentType ?? fromName ?? "", bytes };
};
