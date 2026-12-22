import { Predicate, Result, Schema, SchemaIssue } from "effect";
import type { IncomingMessage } from "node:http";
import type { ValidationIssue } from "../../domain/api.ts";
import { MAX_BODY_BYTES } from "../../domain/limits.ts";
import { BadRequestError, PayloadTooLargeError } from "../../ports/errors.ts";
import type { RequestCtx } from "./request-context.ts";

const tooLarge = (req: IncomingMessage, maxBytes: number): PayloadTooLargeError => {
  req.resume();
  return new PayloadTooLargeError({ message: `request body exceeds ${maxBytes} bytes` });
};

const toBuffer = (chunk: unknown): Buffer => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));

const EMPTY_BYTES = Buffer.alloc(0);

export const readBodyBytes = (req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> => {
  if (Number(req.headers["content-length"] ?? 0) > maxBytes) return Promise.reject(tooLarge(req, maxBytes));
  return new Promise((resolveBody, rejectBody) => {
    let first: Buffer | null = null;
    let rest: Array<Buffer> | null = null;
    let size = 0;
    let overflowed = false;
    const onData = (chunk: unknown): void => {
      if (overflowed) return;
      const buf = toBuffer(chunk);
      size += buf.byteLength;
      if (size > maxBytes) {
        overflowed = true;
        req.off("data", onData);
        rejectBody(tooLarge(req, maxBytes));
        return;
      }
      if (first === null) first = buf;
      else if (rest === null) rest = [first, buf];
      else rest.push(buf);
    };
    req.on("data", onData);
    req.once("error", rejectBody);
    req.once("end", () => {
      if (overflowed) return;
      resolveBody(rest === null ? (first ?? EMPTY_BYTES) : Buffer.concat(rest, size));
    });
  });
};

export const readBodyText = async (req: IncomingMessage): Promise<string> =>
  (await readBodyBytes(req)).toString("utf8");

export const jsonRecordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

export const readJsonRecord = async (req: IncomingMessage): Promise<Readonly<Record<string, unknown>>> => {
  const text = await readBodyText(req);
  if (text.trim() === "") return {};
  try {
    return jsonRecordOf(JSON.parse(text));
  } catch {
    throw new BadRequestError({ message: "request body is not valid JSON", issues: [] });
  }
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const pathOf = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined): string =>
  (path ?? []).map((seg) => String(Predicate.isObject(seg) ? seg.key : seg)).join(".");

export const decodeRequestInput = <A>(schema: Schema.Decoder<A>, input: unknown, what: string): A => {
  const decoded = Schema.decodeUnknownResult(schema)(input, { errors: "all" });
  if (Result.isSuccess(decoded)) return decoded.success;
  const issues: Array<ValidationIssue> = formatIssues(decoded.failure.issue).issues.map((issue) => ({
    path: pathOf(issue.path),
    message: issue.message,
  }));
  throw new BadRequestError({ message: `${what} failed validation`, issues });
};

export const readJsonBody = async <A>(ctx: RequestCtx, schema: Schema.Decoder<A>): Promise<A> =>
  decodeRequestInput(schema, await readJsonRecord(ctx.req), `${ctx.req.method ?? "GET"} ${ctx.url.pathname} body`);
