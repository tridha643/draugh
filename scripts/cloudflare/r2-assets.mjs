// Content-addressed asset store backed by Cloudflare R2 with strict free-tier budget enforcement.
// R2 free tier includes 10 GB-month of storage; this adapter enforces a hard ceiling (default 512 MiB,
// max 8 GiB) with automatic LRU eviction of files no Card uses, so uploads never trigger paid overage charges.

import { workerEvictions } from "../../src/adapters/cloudflare/evictions.ts";
import { opensInline, workerEnvelopeType, workerUploadType } from "../../src/adapters/cloudflare/limits.ts";
import { mimeTypeOf } from "../../src/adapters/http/mime-types.ts";
import { StorageError, sha256Hex } from "./board-storage.mjs";

const DEFAULT_CF_ASSET_BUDGET_BYTES = 512 * 1024 * 1024;
const HARD_MAX_CF_ASSET_BUDGET_BYTES = 8 * 1024 * 1024 * 1024;

/** Types the Worker used to accept. Files already in the bucket keep opening as before. */
const RETIRED_EXT_TO_MIME = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["md", "text/markdown"],
]);

const isValidAssetName = (name) => typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,120}\.[a-z0-9]{1,8}$/i.test(name);

function resolveAssetBudget(rawEnvValue) {
  const parsed = Number(rawEnvValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CF_ASSET_BUDGET_BYTES;
  return Math.min(Math.floor(parsed), HARD_MAX_CF_ASSET_BUDGET_BYTES);
}

function decodeBase64(b64) {
  let bin;
  try {
    bin = atob(b64);
  } catch {
    throw new StorageError(400, "bad_request", "dataBase64 is not valid base64");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function assetBaseHeaders(name) {
  const mime = RETIRED_EXT_TO_MIME.get(name.split(".").at(-1).toLowerCase()) ?? mimeTypeOf(name);
  return {
    "content-type": mime,
    "content-disposition": opensInline(mime) ? "inline" : `attachment; filename="${name}"`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=31536000, immutable",
    "accept-ranges": "bytes",
    "content-security-policy": "default-src 'none'; sandbox",
  };
}

function parseByteRange(header, totalSize) {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] === "" ? totalSize - 1 : Math.min(Number(match[2]), totalSize - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) return null;
  return { start, end, length: end - start + 1 };
}

function validateUploadBytes(bytes, rawMime, budgetBytes) {
  const { mime, ext, maxBytes } = workerUploadType(rawMime ?? "");
  if (!ext) throw new StorageError(400, "bad_request", `unsupported asset content-type: ${mime || "(empty)"}`);
  if (bytes.byteLength === 0) throw new StorageError(400, "bad_request", "asset body is empty");
  if (bytes.byteLength > maxBytes) throw new StorageError(413, "payload_too_large", `asset exceeds ${maxBytes} byte limit`);
  if (bytes.byteLength > budgetBytes) throw new StorageError(413, "payload_too_large", `asset exceeds free-tier budget (${budgetBytes} bytes)`);
  return { mime, ext };
}

async function evictLruForSize(bucket, index, incomingBytes, budgetBytes) {
  const evict = workerEvictions(index.listAssetIndex(), incomingBytes, budgetBytes, index.cardContents);
  if (evict === null) {
    throw new StorageError(413, "payload_too_large", `the workspace asset budget of ${budgetBytes} bytes is held by assets cards still reference`);
  }
  for (const name of evict) {
    await bucket.delete(name);
    index.removeAssetIndex(name);
  }
}

async function serveByteRange(bucket, index, name, rangeHeader, baseHeaders) {
  const head = await bucket.head(name);
  if (!head) throw new StorageError(404, "not_found", `asset ${name} not found`);
  const range = parseByteRange(rangeHeader, head.size);
  if (!range) return new Response("Range Not Satisfiable", { status: 416, headers: { ...baseHeaders, "content-type": "text/plain; charset=utf-8", "content-range": `bytes */${head.size}` } });
  const obj = await bucket.get(name, { range: { offset: range.start, length: range.length } });
  if (!obj) throw new StorageError(404, "not_found", `asset ${name} not found`);
  index.touchAssetIndex(name);
  return new Response(obj.body, {
    status: 206,
    headers: { ...baseHeaders, "content-length": String(range.length), "content-range": `bytes ${range.start}-${range.end}/${head.size}`, etag: obj.httpEtag ?? `"${name}"` },
  });
}

export function createR2AssetStore(bucket, index, rawBudget = DEFAULT_CF_ASSET_BUDGET_BYTES) {
  const budgetBytes = resolveAssetBudget(rawBudget);
  let lastUpload = Promise.resolve();

  async function store(bytes, rawMime) {
    if (!bucket) throw new StorageError(503, "unavailable", "R2 asset bucket is not bound");
    const { mime, ext } = validateUploadBytes(bytes, rawMime, budgetBytes);
    const hash = await sha256Hex(bytes);
    const id = hash.slice(0, 24);
    const name = `${id}.${ext}`;
    // `mimeType` is what the Worker called `contentType` before it matched the main server.
    const view = { id, name, url: `/a/${name}`, contentType: mime, mimeType: mime, bytes: bytes.byteLength, sha256: hash };
    if (index.getAssetIndex(name)) {
      index.touchAssetIndex(name);
      return { ...view, deduplicated: true };
    }
    await evictLruForSize(bucket, index, bytes.byteLength, budgetBytes);
    await bucket.put(name, bytes, { httpMetadata: { contentType: mime }, customMetadata: { sha256: hash } });
    index.upsertAssetIndex({ name, mime, size: bytes.byteLength });
    return { ...view, deduplicated: false };
  }

  // Other requests run while R2 answers, so uploads take turns to keep the index and the bucket in step.
  function upload(bytes, rawMime) {
    const stored = lastUpload.then(() => store(bytes, rawMime));
    lastUpload = stored.catch(() => {});
    return stored;
  }

  return {
    upload,

    uploadEnvelope(body) {
      if (typeof body.dataBase64 !== "string") throw new StorageError(400, "bad_request", "JSON asset upload requires dataBase64");
      return upload(decodeBase64(body.dataBase64), workerEnvelopeType(body));
    },

    async serve(name, request) {
      if (!isValidAssetName(name)) throw new StorageError(400, "bad_request", "invalid asset id");
      if (!bucket) throw new StorageError(503, "unavailable", "R2 asset bucket is not bound");
      const baseHeaders = assetBaseHeaders(name);
      if (request.method === "HEAD") {
        const head = await bucket.head(name);
        if (!head) throw new StorageError(404, "not_found", `asset ${name} not found`);
        return new Response(null, { status: 200, headers: { ...baseHeaders, "content-length": String(head.size), etag: head.httpEtag ?? `"${name}"` } });
      }
      const rangeHeader = request.headers.get("range");
      if (rangeHeader) return serveByteRange(bucket, index, name, rangeHeader, baseHeaders);
      const obj = await bucket.get(name);
      if (!obj) throw new StorageError(404, "not_found", `asset ${name} not found`);
      index.touchAssetIndex(name);
      return new Response(obj.body, { status: 200, headers: { ...baseHeaders, "content-length": String(obj.size), etag: obj.httpEtag ?? `"${name}"` } });
    },
  };
}
