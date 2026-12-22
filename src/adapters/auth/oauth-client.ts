import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { AGENT_SCOPES } from "../../domain/permissions.ts";

const Registration = Schema.Struct({
  client_name: Schema.optionalKey(Schema.String),
  redirect_uris: Schema.Array(Schema.String),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});

export const Consent = Schema.Struct({
  client: Schema.String,
  redirect: Schema.String,
  challenge: Schema.String,
  state: Schema.String,
  name: Schema.String,
  label: Schema.String,
  scopes: Schema.Array(Schema.Literals(AGENT_SCOPES)),
  expires: Schema.Number,
});
export type Consent = typeof Consent.Type;

export type OAuthConfig = { resource: string; approvalBase: string; secret: string };

const single = (params: URLSearchParams) => new Set(params.keys()).size === params.size;
export const queryParam = (params: URLSearchParams, key: string) => params.get(key) ?? "";
export const challengeOf = (text: string) => createHash("sha256").update(text).digest("base64url");
export const oauthError = (error: string) => Response.json({ error }, { status: 400 });
export const parseRegistration = Schema.decodeUnknownOption(Schema.fromJsonString(Registration));

// why: registration is public, so the client_id carries its own signed data instead of filling the database.
export const signValue = (config: OAuthConfig, kind: string, value: string) =>
  createHmac("sha256", config.secret)
    .update(JSON.stringify(["draugh.oauth", config.resource, kind, value]))
    .digest("base64url");

export const sealPayload = (config: OAuthConfig, kind: string, data: typeof Registration.Type | Consent) => {
  const payload = Buffer.from(JSON.stringify({ ...data, nonce: randomBytes(12).toString("base64url") })).toString(
    "base64url",
  );
  return payload + "." + signValue(config, kind, payload);
};

export const openPayload = (config: OAuthConfig, kind: string, value: string) => {
  const [payload, sig, ...extra] = value.split(".");
  if (!payload || !sig || extra.length) return null;
  const expected = Buffer.from(signValue(config, kind, payload));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Buffer.from(payload, "base64url").toString("utf8");
};

const isLoopback = (url: URL) => url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);

const validCallback = (raw: string) => {
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\//.test(raw) || url.username || url.password || raw.length > 512) return false;
  if (url.protocol !== "https:" && !isLoopback(url)) return false;
  return !/[^!-~]|[\\#]/.test(raw) && !["code", "state", "error", "iss"].some((key) => url.searchParams.has(key));
};

// why: RFC 8252 lets a client pick a new port on a loopback IP for each run, but not on `localhost`.
export const sameCallback = (registered: string, requested: string) => {
  if (registered === requested) return true;
  const [a, b] = [new URL(registered), URL.parse(requested)];
  if (!b || !validCallback(requested) || !isLoopback(a) || a.hostname === "localhost") return false;
  a.port = b.port;
  return a.href === b.href;
};

export const registerClient = (config: OAuthConfig, body: string) => {
  const input = Option.getOrNull(parseRegistration(body));
  if (!input) return oauthError("invalid_client_metadata");
  const { client_name = "MCP client", redirect_uris, token_endpoint_auth_method = "none" } = input;
  if (redirect_uris.length < 1 || redirect_uris.length > 5 || !redirect_uris.every(validCallback))
    return oauthError("invalid_redirect_uri");
  if (token_endpoint_auth_method !== "none" || client_name.length > 100) return oauthError("invalid_client_metadata");
  const client_id = sealPayload(config, "client", { client_name, redirect_uris });
  return Response.json(
    {
      client_id,
      client_name,
      redirect_uris,
      token_endpoint_auth_method,
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    { status: 201 },
  );
};

export const requestScopes = (scope: string | null) => {
  if (!scope) return AGENT_SCOPES;
  const requested = scope.trim().split(/ +/);
  const allowed = AGENT_SCOPES.filter((s) => requested.includes(s));
  return allowed.includes("read") && allowed.length === requested.length ? allowed : null;
};

export const validTarget = (config: OAuthConfig, params: URLSearchParams) =>
  single(params) && (!params.has("resource") || params.get("resource") === config.resource);
