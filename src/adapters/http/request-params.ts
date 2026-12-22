import type { IncomingMessage } from "node:http";
import { type CardId, parseCardId } from "../../domain/board.ts";
import { parseFieldMask, pickEntries } from "../../domain/projection.ts";
import { BadRequestError, NotFoundError } from "../../ports/errors.ts";
import { jsonRecordOf, readJsonRecord } from "./request-body.ts";
import type { AuthedCtx, RequestCtx } from "./request-context.ts";
import type { ParsedUrl } from "./request-url.ts";

export const wantsNdjson = ({ url, req }: Pick<RequestCtx, "url" | "req">): boolean => {
  const format = url.rawQuery === "" ? null : url.searchParams().get("format");
  if (format !== null) {
    if (format === "ndjson") return true;
    if (format === "json") return false;
    throw new BadRequestError({
      message: `unsupported format '${format}'; expected 'json' or 'ndjson'`,
      issues: [{ path: "format", message: "expected 'json' or 'ndjson'" }],
    });
  }
  const accept = headerValue(req, "accept");
  return accept !== null && accept.toLowerCase().includes("application/x-ndjson");
};

export const queryFieldMask = (url: ParsedUrl, allowed: ReadonlySet<string>): ReadonlyArray<string> | null => {
  if (url.rawQuery === "") return null;
  const raw = url.searchParams().get("fields");
  if (raw === null) return null;
  const parsed = parseFieldMask(raw, allowed);
  if (!parsed.ok) {
    throw new BadRequestError({ message: parsed.message, issues: [{ path: "fields", message: parsed.message }] });
  }
  return parsed.fields;
};

export const projectFields = <T extends WeakKey>(item: T, fields: ReadonlyArray<string>) =>
  pickEntries(Object.entries(item), fields);

export const projectListFields = <T extends WeakKey>(
  items: ReadonlyArray<T>,
  fields: ReadonlyArray<string> | null,
): ReadonlyArray<unknown> => (fields === null ? items : items.map((item) => projectFields(item, fields)));

export const headerValue = (req: IncomingMessage, name: string): string | null => {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value.trim() === "" ? null : value.trim();
};

export const decodePathParam = (raw: string | undefined): string => {
  if (raw === undefined || raw === "") return "";
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new BadRequestError({ message: "malformed path parameter", issues: [] });
  }
};

export const cardIdParam = (ctx: RequestCtx): CardId => {
  const id = parseCardId(decodePathParam(ctx.params["id"]));
  if (id === null)
    throw new BadRequestError({ message: "invalid card id", issues: [{ path: "id", message: "expected a card id" }] });
  return id;
};

export const orNotFound = <A>(value: A | null, message: string): A => {
  if (value === null) throw new NotFoundError({ message });
  return value;
};

const NUMERIC_QUERY_KEYS: ReadonlySet<string> = new Set(["since", "limit"]);

/** Query string as a decodable record: `since` / `limit` become numbers, other keys stay strings. */
export const queryRecord = (url: ParsedUrl, keys: ReadonlyArray<string>) => {
  if (url.rawQuery === "") return {};
  const params = url.searchParams();
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = params.get(key);
      if (value === null) return [];
      return [[key, NUMERIC_QUERY_KEYS.has(key) ? Number(value) : value] as const];
    }),
  );
};

export const queryFlag = (url: ParsedUrl, key: string): boolean => {
  if (url.rawQuery === "") return false;
  const value = url.searchParams().get(key);
  return value === "1" || value === "true";
};

export const nonNegativeInt = (raw: string | null): number => {
  const n = Number(raw ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export const idempotencyFields = (req: IncomingMessage) => {
  const key = headerValue(req, "idempotency-key");
  return key === null ? {} : { idempotencyKey: key };
};

export const withIdempotencyHeader = async (ctx: AuthedCtx): Promise<Readonly<Record<string, unknown>>> => ({
  ...jsonRecordOf(await readJsonRecord(ctx.req)),
  ...idempotencyFields(ctx.req),
});
