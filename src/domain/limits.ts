/** Global request body ceiling (`413 payload_too_large`). */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** Video asset upload ceiling on `POST /v1/assets` (`413 payload_too_large`). */
export const MAX_VIDEO_ASSET_BYTES = 64 * 1024 * 1024;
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

const ASSET_EXTENSION_BY_MIME: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
]);

/** Media types `/a/:id` may serve `Content-Disposition: inline`; everything else is `attachment`. */
export const SAFE_INLINE_ASSET_MIMES: ReadonlySet<string> = new Set(ASSET_EXTENSION_BY_MIME.keys());

/** Trace files a `trace` card's `assetUrl` points at; `/a/:id` only ever serves them as attachments. */
const TRACE_ASSET_EXTENSION_BY_MIME: ReadonlyMap<string, string> = new Map([
  ["application/json", "json"],
  ["application/x-ndjson", "jsonl"],
  ["application/jsonl", "jsonl"],
]);

const mimeEssence = (mime: string): string =>
  mime
    .replace(/;[\s\S]*/, "")
    .trim()
    .toLowerCase();

/** File extension (without dot) for an uploadable image, video, or trace MIME type, or `null` if unsupported. */
export const assetExtensionForMime = (mime: string): string | null => {
  const essence = mimeEssence(mime);
  return ASSET_EXTENSION_BY_MIME.get(essence) ?? TRACE_ASSET_EXTENSION_BY_MIME.get(essence) ?? null;
};

/** True when `mime` (parameters such as `; charset=` ignored) is a safe inline image or video type. */
export const isSafeInlineMime = (mime: string): boolean => SAFE_INLINE_ASSET_MIMES.has(mimeEssence(mime));

/** Upload body ceiling for `POST /v1/assets`: 64 MiB for videos, 16 MiB for images and traces. */
export const assetBodyLimit = (mime: string): number =>
  mime.startsWith("video/") ? MAX_VIDEO_ASSET_BYTES : MAX_BODY_BYTES;
