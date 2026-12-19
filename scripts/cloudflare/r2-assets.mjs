// Content-addressed asset store backed by Cloudflare R2 with strict free-tier budget enforcement.
// R2 free tier includes 10 GB-month of storage; this adapter enforces a hard ceiling (default 512 MiB,
// max 8 GiB) with automatic LRU eviction so uploads never trigger paid overage charges.

import { StorageError, sha256Hex } from "./board-storage.mjs";

const DEFAULT_CF_ASSET_BUDGET_BYTES = 512 * 1024 * 1024;
const HARD_MAX_CF_ASSET_BUDGET_BYTES = 8 * 1024 * 1024 * 1024;
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_VIDEO_ASSET_BYTES = 64 * 1024 * 1024;

const INLINE_MIME_TO_EXT = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/ogg", "ogg"],
]);

const ATTACHMENT_MIME_TO_EXT = new Map([
  ["image/svg+xml", "svg"],
  ["application/pdf", "pdf"],
  ["application/json", "json"],
  ["application/x-ndjson", "ndjson"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
  ["text/markdown", "md"],
]);

const EXT_TO_MIME = new Map([...[...INLINE_MIME_TO_EXT, ...ATTACHMENT_MIME_TO_EXT].map(([mime, ext]) => [ext, mime])]);

const mimeEssence = (raw) => String(raw ?? "").split(";")[0].trim().toLowerCase();
const extensionForMime = (mime) => INLINE_MIME_TO_EXT.get(mimeEssence(mime)) ?? ATTACHMENT_MIME_TO_EXT.get(mimeEssence(mime)) ?? null;
const isSafeInlineMime = (mime) => INLINE_MIME_TO_EXT.has(mimeEssence(mime));
const isValidAssetName = (name) => typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,120}\.[a-z0-9]{1,8}$/i.test(name);

function mimeForFilename(name) {
  const dot = String(name ?? "").lastIndexOf(".");
  return dot === -1 ? null : (EXT_TO_MIME.get(name.slice(dot + 1).toLowerCase()) ?? null);
}

function resolveAssetBudget(rawEnvValue) {
  const parsed = Number(rawEnvValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CF_ASSET_BUDGET_BYTES;
  return Math.min(Math.floor(parsed), HARD_MAX_CF_ASSET_BUDGET_BYTES);
}

export function decodeBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function assetBaseHeaders(name) {
  const mime = mimeForFilename(name) ?? "application/octet-stream";
  return {
    "content-type": mime,
    "content-disposition": isSafeInlineMime(mime) ? "inline" : `attachment; filename="${name}"`,
    "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=31536000, immutable",
    "accept-ranges": "bytes",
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
  const mime = mimeEssence(rawMime);
  const ext = extensionForMime(mime);
  if (!ext) throw new StorageError(400, "bad_request", `unsupported asset content-type: ${mime || "(empty)"}`);
  const limit = mime.startsWith("video/") ? MAX_VIDEO_ASSET_BYTES : MAX_ASSET_BYTES;
  if (bytes.byteLength === 0) throw new StorageError(400, "bad_request", "asset body is empty");
  if (bytes.byteLength > limit) throw new StorageError(413, "payload_too_large", `asset exceeds ${limit} byte limit`);
  if (bytes.byteLength > budgetBytes) throw new StorageError(413, "payload_too_large", `asset exceeds free-tier budget (${budgetBytes} bytes)`);
  return { mime, ext };
}

async function evictLruForSize(bucket, index, incomingBytes, budgetBytes) {
  const entries = index.listAssetIndex();
  let totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
  for (const entry of entries) {
    if (totalBytes + incomingBytes <= budgetBytes) break;
    await bucket.delete(entry.name);
    index.removeAssetIndex(entry.name);
    totalBytes -= entry.size;
  }
}

async function serveByteRange(bucket, index, name, rangeHeader, baseHeaders) {
  const head = await bucket.head(name);
  if (!head) throw new StorageError(404, "not_found", `asset ${name} not found`);
  const range = parseByteRange(rangeHeader, head.size);
  if (!range) return new Response("Range Not Satisfiable", { status: 416, headers: { "content-range": `bytes */${head.size}` } });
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
    const existing = index.getAssetIndex(name);
    if (existing) {
      index.touchAssetIndex(name);
      return { id, name, url: `/a/${name}`, mimeType: mime, bytes: existing.size, deduplicated: true };
    }
    await evictLruForSize(bucket, index, bytes.byteLength, budgetBytes);
    await bucket.put(name, bytes, { httpMetadata: { contentType: mime }, customMetadata: { sha256: hash } });
    index.upsertAssetIndex({ name, mime, size: bytes.byteLength });
    return { id, name, url: `/a/${name}`, mimeType: mime, bytes: bytes.byteLength, deduplicated: false };
  }

  return {
    // Other requests run while R2 answers, so uploads take turns to keep the index and the bucket in step.
    upload(bytes, rawMime) {
      const upload = lastUpload.then(() => store(bytes, rawMime));
      lastUpload = upload.catch(() => {});
      return upload;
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
