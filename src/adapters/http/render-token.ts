import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { CardId } from "../../domain/board.ts";
import { BoardId } from "../../domain/workspace.ts";

/** Default signed render-token lifetime: 10 minutes. */
export const DEFAULT_RENDER_TOKEN_TTL_MS = 10 * 60 * 1000;

export interface RenderTokenScope {
  readonly boardId: BoardId;
  readonly cardId: CardId;
  readonly rev?: string | null | undefined;
}

const RenderTokenPayloadSchema = Schema.Struct({
  b: BoardId,
  c: CardId,
  r: Schema.optionalKey(Schema.String),
  exp: Schema.Number,
});
type RenderTokenPayload = typeof RenderTokenPayloadSchema.Type;

const decodePayload = Schema.decodeUnknownOption(Schema.fromJsonString(RenderTokenPayloadSchema));

export interface RenderTokenCodec {
  readonly sign: (scope: RenderTokenScope) => string;
  readonly verify: (token: string, expected: RenderTokenScope) => boolean;
  readonly ttlMs: number;
}

export interface RenderTokenOptions {
  /** 256-bit HMAC secret; defaults to a fresh per-process CSPRNG secret. */
  readonly secret?: Buffer;
  /** Token lifetime in milliseconds; defaults to 10 minutes. */
  readonly ttlMs?: number;
  readonly now?: () => number;
}

const signBody = (body: string, secret: Buffer): Buffer => createHmac("sha256", secret).update(body).digest();

const signatureMatches = (body: string, sigB64: string, secret: Buffer): boolean => {
  const presented = Buffer.from(sigB64, "base64url");
  if (presented.toString("base64url") !== sigB64) return false;
  const expected = signBody(body, secret);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
};

const scopeMatches = (payload: RenderTokenPayload, expected: RenderTokenScope, nowMs: number): boolean => {
  if (payload.exp <= nowMs) return false;
  if (payload.b !== expected.boardId || payload.c !== expected.cardId) return false;
  return payload.r === undefined || payload.r === expected.rev;
};

/**
 * Short-lived HMAC-SHA256 render tokens scoping `/s/:id` access to `{ boardId, cardId, rev?, exp }`
 * when `publicRead === "off"`, verified with constant-time signature comparison.
 */
export const createRenderTokenCodec = (options: RenderTokenOptions = {}): RenderTokenCodec => {
  const secret = options.secret ?? randomBytes(32);
  const ttlMs = options.ttlMs ?? DEFAULT_RENDER_TOKEN_TTL_MS;
  const now = options.now ?? Date.now;

  const sign = (scope: RenderTokenScope): string => {
    const payload = {
      b: scope.boardId,
      c: scope.cardId,
      r: scope.rev ?? undefined,
      exp: now() + ttlMs,
    };
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return `${body}.${signBody(body, secret).toString("base64url")}`;
  };

  const verify = (token: string, expected: RenderTokenScope): boolean => {
    const dot = token.indexOf(".");
    const body = token.slice(0, dot);
    const sigB64 = token.slice(dot + 1);
    if (!signatureMatches(body, sigB64, secret)) return false;
    const decoded = decodePayload(Buffer.from(body, "base64url").toString("utf8"));
    return Option.isSome(decoded) && scopeMatches(decoded.value, expected, now());
  };

  return { sign, verify, ttlMs };
};
