/** Global request body ceiling (`413 payload_too_large`). */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** Video asset upload ceiling on `POST /v1/assets` (`413 payload_too_large`). */
export const MAX_VIDEO_ASSET_BYTES = 64 * 1024 * 1024;
/** A base64 JSON envelope of the largest video asset, plus room for its other fields. */
export const ASSET_ENVELOPE_BODY_LIMIT = Math.ceil((MAX_VIDEO_ASSET_BYTES * 4) / 3) + 1024 * 1024;
/** Card content payload ceiling (`413 payload_too_large`). */
export const MAX_CARD_BYTES = 2 * 1024 * 1024;
/** Longest human mark note or agent reply body, in chars (`400 bad_request`). */
export const MAX_MARK_TEXT = 8_000;
/** Longest card title, in chars (`400 bad_request`). */
export const MAX_TITLE_CHARS = 500;
/** Default `read_card` text budget, in chars; longer content is truncated with `rawUrl`. */
export const PART_TEXT_CAP = 8_000;
/** Most human canvas shapes (pen, boxes, arrows, text) one board holds (`400 bad_request`). */
export const MAX_CANVAS_SHAPES = 2000;
/** Most grouping frames one board holds (`400 bad_request`). */
export const MAX_CANVAS_FRAMES = 200;
/** Concurrent held SSE streams + enroll long-polls (`503 unavailable` beyond). */
export const MAX_HOLD_CONNECTIONS = 32;
/** Maximum live webhook registrations kept per board (`400 bad_request` beyond). */
export const MAX_WEBHOOKS_PER_BOARD = 32;
/** Maximum per-instance feedback cursors retained per board (oldest evicted first). */
export const MAX_FEEDBACK_CURSORS = 256;
/** Maximum persisted idempotency replay entries retained per board (oldest evicted first). */
export const MAX_IDEMPOTENCY_ENTRIES = 1_000;
/** Maximum byte length of a single stdio JSON-RPC line (`mcp` / `channel`). */
export const MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024;
/** Maximum byte length of a single buffered SSE frame (`channel` / `watch`). */
export const MAX_SSE_FRAME_BYTES = 4 * 1024 * 1024;
/** Maximum webhook response bytes drained before cancelling the receiver's stream. */
export const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
/** Maximum response bytes read from X-post hydration providers. */
export const MAX_X_RESPONSE_BYTES = 5 * 1024 * 1024;
/** Concurrent active pending `/auth/enroll` device-code requests (`503 unavailable` beyond). */
export const MAX_PENDING_ENROLLMENTS = 64;

/** Workspace-wide asset byte budget; uploads evict unreferenced assets, least recently served first, to fit. */
export const DEFAULT_ASSET_BUDGET_BYTES = 512 * 1024 * 1024;

/** Raster images and web videos: rendered inline by `/a/:id`, with byte-range scrubbing. */
const INLINE_ASSET_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
]);

/** Accepted uploads that may carry script or markup: `/a/:id` serves them only as sandboxed attachments. */
const ATTACHMENT_ASSET_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["image/svg+xml", "svg"],
  ["application/json", "json"],
  ["application/x-ndjson", "ndjson"],
  ["application/jsonl", "jsonl"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
  ["application/pdf", "pdf"],
]);

/** Media types `/a/:id` may serve `Content-Disposition: inline`; everything else is `attachment`. */
export const SAFE_INLINE_ASSET_MIMES: ReadonlySet<string> = new Set(INLINE_ASSET_EXTENSIONS.keys());

/** Lowercased media type without parameters such as `; charset=`. */
export const mimeEssence = (mime: string): string =>
  mime
    .replace(/;[\s\S]*/, "")
    .trim()
    .toLowerCase();

/** File extension (without dot) for an uploadable asset MIME type, or `null` if unsupported. */
export const assetExtensionForMime = (mime: string): string | null => {
  const essence = mimeEssence(mime);
  return INLINE_ASSET_EXTENSIONS.get(essence) ?? ATTACHMENT_ASSET_EXTENSIONS.get(essence) ?? null;
};

const MIME_BY_ASSET_EXTENSION: ReadonlyMap<string, string> = new Map([
  ...[...INLINE_ASSET_EXTENSIONS, ...ATTACHMENT_ASSET_EXTENSIONS].map(([mime, ext]) => [ext, mime] as const),
  ["jpg", "image/jpeg"],
  ["jsonl", "application/x-ndjson"],
]);

/** Uploadable MIME type for a file name's extension (`chart.PNG` -> `image/png`), or `null`. */
export const assetMimeForFilename = (filename: string): string | null => {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? null : (MIME_BY_ASSET_EXTENSION.get(filename.slice(dot + 1).toLowerCase()) ?? null);
};

/** True when `mime` (parameters such as `; charset=` ignored) is a safe inline image or video type. */
export const isSafeInlineMime = (mime: string): boolean => SAFE_INLINE_ASSET_MIMES.has(mimeEssence(mime));

/** Upload body ceiling for `POST /v1/assets`: 64 MiB for videos, 16 MiB for everything else. */
export const assetBodyLimit = (mime: string): number =>
  mime.startsWith("video/") ? MAX_VIDEO_ASSET_BYTES : MAX_BODY_BYTES;
