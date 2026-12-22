import { Option, Schema } from "effect";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { type AssetUpload, UploadAssetRequest, uploadFromEnvelope } from "../../../domain/assets.ts";
import { ASSET_ENVELOPE_BODY_LIMIT, assetBodyLimit, isSafeInlineMime, mimeEssence } from "../../../domain/limits.ts";
import { BadRequestError } from "../../../ports/errors.ts";
import { etagMatches } from "../http-cache.ts";
import { mimeTypeOf } from "../mime-types.ts";
import { readBodyBytes } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import { decodePathParam, headerValue, orNotFound } from "../request-params.ts";
import { DEFAULT_SECURITY_HEADERS, type ResponseHeaders, sendJson, sendResponseBody } from "../responses.ts";
import type { AuthedRouteHandlers } from "../route-handlers.ts";

const BYTE_RANGE_RE = /^bytes=(\d*)-(\d*)$/;

type ByteRange = { readonly start: number; readonly end: number };

const suffixRange = (suffix: number, total: number): ByteRange | null =>
  suffix === 0 ? null : { start: Math.max(0, total - suffix), end: total - 1 };

const parseByteRange = (raw: string, total: number): ByteRange | null => {
  const match = BYTE_RANGE_RE.exec(raw);
  if (match === null || total === 0) return null;
  const [, startText, endText] = match;
  if (startText === "") return suffixRange(Number(endText), total);
  const start = Number(startText);
  const end = endText === "" ? total - 1 : Math.min(Number(endText), total - 1);
  return start <= end ? { start, end } : null;
};

const IMMUTABLE_PRIVATE_CACHE = "private, max-age=31536000, immutable";

const sendStreamed = async (
  res: ServerResponse,
  status: number,
  contentType: string,
  contentLength: number,
  headers: ResponseHeaders,
  source: NodeJS.ReadableStream,
): Promise<void> => {
  res.writeHead(status, {
    ...DEFAULT_SECURITY_HEADERS,
    ...headers,
    "Content-Type": contentType,
    "Content-Length": contentLength,
  });
  await pipeline(source, res).catch(() => undefined);
};

/** Raster images and web videos render inline with byte-range scrubbing; everything else downloads as attachment. */
const asset = async (ctx: AuthedCtx): Promise<void> => {
  const name = decodePathParam(ctx.params["id"]);
  const entry = orNotFound(await ctx.opts.workspace.openAsset(name), `asset ${name} not found`);
  const mime = mimeTypeOf(name);
  const baseHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": IMMUTABLE_PRIVATE_CACHE,
    ETag: entry.etag,
    "Content-Disposition": isSafeInlineMime(mime) ? "inline" : `attachment; filename="${name}"`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (etagMatches(headerValue(ctx.req, "if-none-match"), entry.etag)) {
    ctx.res.writeHead(304, { ...DEFAULT_SECURITY_HEADERS, ...baseHeaders });
    ctx.res.end();
    return;
  }
  const rangeHeader = headerValue(ctx.req, "range");
  if (rangeHeader === null) {
    await sendStreamed(ctx.res, 200, mime, entry.size, baseHeaders, entry.stream());
    return;
  }
  const range = parseByteRange(rangeHeader, entry.size);
  if (range === null) {
    sendResponseBody(ctx.res, 416, "text/plain; charset=utf-8", "", {
      ...baseHeaders,
      "Content-Range": `bytes */${entry.size}`,
    });
    return;
  }
  await sendStreamed(
    ctx.res,
    206,
    mime,
    range.end - range.start + 1,
    { ...baseHeaders, "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}` },
    entry.stream(range),
  );
};

const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(UploadAssetRequest));

/** A `{ contentType, dataBase64, filename? }` envelope, or `null` when the JSON body is itself the asset. */
const envelopeUpload = (body: Buffer): AssetUpload | null => {
  const envelope = decodeEnvelope(body.toString("utf8"));
  if (Option.isNone(envelope)) return null;
  const upload = uploadFromEnvelope(envelope.value);
  if (upload === null) {
    throw new BadRequestError({
      message: "dataBase64 is not valid base64",
      issues: [{ path: "dataBase64", message: "expected base64" }],
    });
  }
  return upload;
};

const assetUpload = async (req: IncomingMessage): Promise<AssetUpload> => {
  const contentType = mimeEssence(headerValue(req, "content-type") ?? "");
  if (contentType !== "application/json")
    return { contentType, bytes: await readBodyBytes(req, assetBodyLimit(contentType)) };
  const body = await readBodyBytes(req, ASSET_ENVELOPE_BODY_LIMIT);
  return envelopeUpload(body) ?? { contentType, bytes: body };
};

/** Raw bytes (their own `Content-Type`) or a base64 JSON envelope in, content-addressed `/a/<id>.<ext>` out. */
const uploadAsset = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 201, await ctx.opts.workspace.uploadAsset(await assetUpload(ctx.req), ctx.caller));

export const assetRoutes = {
  "POST /v1/assets": uploadAsset,
  "GET /a/:id": asset,
} satisfies AuthedRouteHandlers;
