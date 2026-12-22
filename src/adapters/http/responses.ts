import type { ServerResponse } from "node:http";
import { httpStatusForError } from "../../domain/api.ts";
import { type DeskError, InternalError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { oauthChallenge } from "../auth/oauth.ts";
import { isDeskError } from "../mcp/tools.ts";

export type ResponseHeaders = Readonly<Record<string, string>>;

export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

const NDJSON_CONTENT_TYPE = "application/x-ndjson; charset=utf-8";

export const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

export const DEFAULT_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
} as const satisfies ResponseHeaders;

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const satisfies ResponseHeaders;

const byteLengthOf = (body: string | Uint8Array): number =>
  body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(body);

export const sendResponseBody = (
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string | Uint8Array,
  headers?: ResponseHeaders,
): void => {
  const length = byteLengthOf(body);
  res.writeHead(
    status,
    headers === undefined
      ? { ...DEFAULT_SECURITY_HEADERS, "Content-Type": contentType, "Content-Length": length }
      : { ...DEFAULT_SECURITY_HEADERS, ...headers, "Content-Type": contentType, "Content-Length": length },
  );
  res.end(body);
};

export const sendJson = (res: ServerResponse, status: number, payload: unknown, headers?: ResponseHeaders): void =>
  sendResponseBody(res, status, JSON_CONTENT_TYPE, JSON.stringify(payload), headers);

export const sendJsonRaw = (
  res: ServerResponse,
  status: number,
  body: string | Uint8Array,
  headers?: ResponseHeaders,
): void => sendResponseBody(res, status, JSON_CONTENT_TYPE, body, headers);

export const sendNdjson = (res: ServerResponse, items: ReadonlyArray<unknown>): void => {
  res.writeHead(200, { ...DEFAULT_SECURITY_HEADERS, "Content-Type": NDJSON_CONTENT_TYPE });
  for (const item of items) res.write(`${JSON.stringify(item)}\n`);
  res.end();
};

export const sendPng = (res: ServerResponse, png: Uint8Array): void => sendResponseBody(res, 200, "image/png", png);

export const errorResponseHeaders = (err: DeskError): ResponseHeaders | undefined => {
  switch (err._tag) {
    case "UnavailableError":
      return { "Retry-After": String(err.retryAfterSeconds) };
    case "UnauthorizedError":
      return { "WWW-Authenticate": "Bearer" };
    default:
      return undefined;
  }
};

export const sendErrorResponse = (res: ServerResponse, err: unknown, noStore: boolean, resource?: string): void => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const deskError = isDeskError(err) ? err : new InternalError({ message: "unhandled route error", cause: err });
  const envelope = toApiErrorEnvelope(deskError);
  const extra =
    resource && deskError._tag === "UnauthorizedError"
      ? { "WWW-Authenticate": oauthChallenge(resource) }
      : errorResponseHeaders(deskError);
  const headers = noStore ? { ...NO_STORE_HEADERS, ...extra } : extra;
  sendJson(res, httpStatusForError(envelope.error.code), envelope, headers);
};

export const memoJsonBuf = <T extends WeakKey>(): ((value: T) => Buffer) => {
  const cache = new WeakMap<T, Buffer>();
  return (value: T): Buffer => {
    const cached = cache.get(value);
    if (cached !== undefined) return cached;
    const buf = Buffer.from(JSON.stringify(value), "utf8");
    cache.set(value, buf);
    return buf;
  };
};
