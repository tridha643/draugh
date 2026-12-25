import {
  MAX_MARK_TEXT,
  assetBodyLimit,
  assetExtensionForMime,
  isSafeInlineMime,
  mimeEssence,
} from "../../domain/limits.ts";
import { truncateText } from "../../domain/mark-views.ts";

export const workerMarkText = (text: string) => ({
  text: truncateText(text, MAX_MARK_TEXT),
  textTruncated: text.length > MAX_MARK_TEXT,
});

export const workerUploadType = (contentType: string) => {
  const mime = mimeEssence(contentType);
  return { mime, ext: assetExtensionForMime(mime), maxBytes: assetBodyLimit(mime) };
};

export const opensInline = (mime: string): boolean => isSafeInlineMime(mime) || mime.startsWith("audio/");
