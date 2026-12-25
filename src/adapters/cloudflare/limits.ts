import { Option, Schema } from "effect";
import { UploadAssetRequest } from "../../domain/assets.ts";
import {
  MAX_MARK_TEXT,
  assetBodyLimit,
  assetExtensionForMime,
  assetMimeForFilename,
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

const WorkerEnvelope = Schema.Struct({ ...UploadAssetRequest.fields, mimeType: Schema.optionalKey(Schema.String) });
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(WorkerEnvelope));

export const workerEnvelope = (bytes: Uint8Array) => Option.getOrNull(decodeEnvelope(new TextDecoder().decode(bytes)));

// why: only the Worker took `mimeType` before it took `contentType`, so its clients still send it.
export const workerEnvelopeType = (body: {
  readonly contentType?: unknown;
  readonly mimeType?: unknown;
  readonly filename?: unknown;
}) => String(body.contentType ?? body.mimeType ?? assetMimeForFilename(String(body.filename)) ?? "");

export const opensInline = (mime: string): boolean => isSafeInlineMime(mime) || mime.startsWith("audio/");
