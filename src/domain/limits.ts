export const MAX_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_VIDEO_ASSET_BYTES = 64 * 1024 * 1024;
export const ASSET_ENVELOPE_BODY_LIMIT = Math.ceil((MAX_VIDEO_ASSET_BYTES * 4) / 3) + 1024 * 1024;
export const MAX_CARD_BYTES = 2 * 1024 * 1024;
export const MAX_MARK_TEXT = 8_000;
export const MAX_TITLE_CHARS = 500;
export const PART_TEXT_CAP = 8_000;
export const MAX_CANVAS_SHAPES = 2000;
export const MAX_CANVAS_FRAMES = 200;
export const MAX_HOLD_CONNECTIONS = 32;
export const MAX_WEBHOOKS_PER_BOARD = 32;
export const MAX_THREADS_PER_BOARD = 8;
export const MAX_FEEDBACK_CURSORS = 256;
export const MAX_IDEMPOTENCY_ENTRIES = 1_000;
export const MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024;
export const MAX_SSE_FRAME_BYTES = 4 * 1024 * 1024;
export const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
export const MAX_X_RESPONSE_BYTES = 5 * 1024 * 1024;

export const DEFAULT_ASSET_BUDGET_BYTES = 512 * 1024 * 1024;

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

const ATTACHMENT_ASSET_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["image/svg+xml", "svg"],
  ["application/json", "json"],
  ["application/x-ndjson", "ndjson"],
  ["application/jsonl", "jsonl"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
  ["application/pdf", "pdf"],
]);

export const SAFE_INLINE_ASSET_MIMES: ReadonlySet<string> = new Set(INLINE_ASSET_EXTENSIONS.keys());

export const mimeEssence = (mime: string): string =>
  mime
    .replace(/;[\s\S]*/, "")
    .trim()
    .toLowerCase();

export const assetExtensionForMime = (mime: string): string | null => {
  const essence = mimeEssence(mime);
  return INLINE_ASSET_EXTENSIONS.get(essence) ?? ATTACHMENT_ASSET_EXTENSIONS.get(essence) ?? null;
};

const MIME_BY_ASSET_EXTENSION: ReadonlyMap<string, string> = new Map([
  ...[...INLINE_ASSET_EXTENSIONS, ...ATTACHMENT_ASSET_EXTENSIONS].map(([mime, ext]) => [ext, mime] as const),
  ["jpg", "image/jpeg"],
  ["jsonl", "application/x-ndjson"],
]);

export const assetMimeForFilename = (filename: string): string | null => {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? null : (MIME_BY_ASSET_EXTENSION.get(filename.slice(dot + 1).toLowerCase()) ?? null);
};

export const isSafeInlineMime = (mime: string): boolean => SAFE_INLINE_ASSET_MIMES.has(mimeEssence(mime));

export const assetBodyLimit = (mime: string): number =>
  mime.startsWith("video/") ? MAX_VIDEO_ASSET_BYTES : MAX_BODY_BYTES;
