import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { AGENT_SCOPES } from "../../domain/permissions.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import { isGrantRequest, oauthDelivery } from "./enrollment.ts";

const Registration = Schema.Struct({
  client_name: Schema.optionalKey(Schema.String),
  redirect_uris: Schema.Array(Schema.String),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});
const Review = Schema.Struct({
  request: Schema.String,
  action: Schema.Literals(["review", "approve", "deny"]),
  instance: Schema.optionalKey(Schema.String),
  scopes: Schema.optionalKey(Schema.Array(Schema.Literals(AGENT_SCOPES))),
  replace: Schema.optionalKey(Schema.String),
});
const Consent = Schema.Struct({
  client: Schema.String,
  redirect: Schema.String,
  challenge: Schema.String,
  state: Schema.String,
  name: Schema.String,
  label: Schema.String,
  scopes: Schema.Array(Schema.Literals(AGENT_SCOPES)),
  expires: Schema.Number,
});
type Consent = typeof Consent.Type;
type Enrollment = Pick<AuthHandlers, "approveOAuth" | "pollEnrollment">;
export type OAuthConfig = { resource: string; approvalBase: string; secret: string };

const single = (params: URLSearchParams) => new Set(params.keys()).size === params.size;
const param = (params: URLSearchParams, key: string) => params.get(key) ?? "";
const hash = (text: string) => createHash("sha256").update(text).digest("base64url");
const error = (error: string) => Response.json({ error }, { status: 400 });
const parseRegistration = Schema.decodeUnknownOption(Schema.fromJsonString(Registration));
const parseConsent = Schema.decodeUnknownOption(Schema.fromJsonString(Consent));

// Public registration never writes a row. Bind the exact callback list and client name to this issuer.
const sign = (config: OAuthConfig, kind: string, value: string) =>
  createHmac("sha256", config.secret)
    .update(JSON.stringify(["draugh.oauth", config.resource, kind, value]))
    .digest("base64url");

const seal = (config: OAuthConfig, kind: string, data: typeof Registration.Type | Consent) => {
  const payload = Buffer.from(JSON.stringify({ ...data, nonce: randomBytes(12).toString("base64url") })).toString(
    "base64url",
  );
  return payload + "." + sign(config, kind, payload);
};

const open = (config: OAuthConfig, kind: string, value: string) => {
  const [payload, sig, ...extra] = value.split(".");
  if (!payload || !sig || extra.length) return null;
  const expected = Buffer.from(sign(config, kind, payload));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Buffer.from(payload, "base64url").toString("utf8");
};

/** Desktop clients listen on their own machine. Plain HTTP never leaves it. */
const isLoopback = (url: URL) => url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);

const validCallback = (raw: string) => {
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\//.test(raw) || url.username || url.password || raw.length > 512) return false;
  if (url.protocol !== "https:" && !isLoopback(url)) return false;
  return !/[^!-~]|[\\#]/.test(raw) && !["code", "state", "error", "iss"].some((key) => url.searchParams.has(key));
};

/** RFC 8252 lets a client pick a new port on a loopback IP for each run. `localhost` and the rest must match exactly. */
const sameCallback = (registered: string, requested: string) => {
  if (registered === requested) return true;
  const [a, b] = [new URL(registered), URL.parse(requested)];
  if (!b || !validCallback(requested) || !isLoopback(a) || a.hostname === "localhost") return false;
  a.port = b.port;
  return a.href === b.href;
};

const register = (config: OAuthConfig, body: string) => {
  const input = Option.getOrNull(parseRegistration(body));
  if (!input) return error("invalid_client_metadata");
  const { client_name = "MCP client", redirect_uris, token_endpoint_auth_method = "none" } = input;
  if (redirect_uris.length < 1 || redirect_uris.length > 5 || !redirect_uris.every(validCallback))
    return error("invalid_redirect_uri");
  if (token_endpoint_auth_method !== "none" || client_name.length > 100) return error("invalid_client_metadata");
  const client_id = seal(config, "client", { client_name, redirect_uris });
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

const requestScopes = (scope: string | null) => {
  if (!scope) return AGENT_SCOPES;
  const requested = scope.trim().split(/ +/);
  const allowed = AGENT_SCOPES.filter((s) => requested.includes(s));
  return allowed.includes("read") && allowed.length === requested.length ? allowed : null;
};

const validTarget = (config: OAuthConfig, params: URLSearchParams) =>
  single(params) && (!params.has("resource") || params.get("resource") === config.resource);

const authorize = (config: OAuthConfig, params: URLSearchParams) => {
  if (!validTarget(config, params) || params.get("response_type") !== "code") return error("invalid_request");
  const client = param(params, "client_id");
  const registration = Option.getOrNull(parseRegistration(open(config, "client", client)));
  const redirect = param(params, "redirect_uri");
  if (!registration?.redirect_uris.some((uri) => sameCallback(uri, redirect))) return error("invalid_client");
  return redirectToReview(config, params, client, redirect, registration.client_name ?? "MCP client");
};

const redirectToReview = (
  config: OAuthConfig,
  params: URLSearchParams,
  client: string,
  redirect: string,
  name: string,
) => {
  const challenge = param(params, "code_challenge");
  const state = param(params, "state");
  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge) || state.length > 1024)
    return error("invalid_request");
  const scopes = requestScopes(params.get("scope"));
  if (!scopes) return error("invalid_scope");
  const label = params.get("label") ?? params.get("name") ?? "";
  const request = seal(config, "consent", {
    client,
    redirect,
    name,
    label: label.slice(0, 32),
    challenge,
    state,
    scopes,
    expires: Date.now() + 600000,
  });
  return new Response(null, { status: 302, headers: { location: config.approvalBase + "/login?oauth=" + request } });
};

// A code is only a random nonce. Only the right PKCE verifier can reconstruct the one-time claim key.
const claimKey = (config: OAuthConfig, code: string, client: string, redirect: string, challenge: string) =>
  oauthDelivery(sign(config, "claim", JSON.stringify([code, client, redirect, challenge])));

const exchange = async (config: OAuthConfig, params: URLSearchParams, host: Pick<Enrollment, "pollEnrollment">) => {
  if (!validTarget(config, params) || params.get("grant_type") !== "authorization_code")
    return error("invalid_request");
  const verifier = param(params, "code_verifier");
  const code = param(params, "code");
  if (!/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) || !/^[\w-]{43}$/.test(code)) return error("invalid_grant");
  const key = claimKey(config, code, param(params, "client_id"), param(params, "redirect_uri"), hash(verifier));
  const grant = await host.pollEnrollment(key).catch(() => null);
  if (grant?.status !== "approved") return error("invalid_grant");
  return Response.json({ access_token: grant.token, token_type: "Bearer", scope: grant.scopes.join(" ") });
};

const requested = (allowed: Consent["scopes"], scopes: Consent["scopes"]) =>
  scopes.includes("read") && scopes.every((scope) => allowed.includes(scope)) && scopes.length === new Set(scopes).size;

const grantAccess = async (
  config: OAuthConfig,
  host: Enrollment,
  caller: Caller,
  consent: Consent,
  body: typeof Review.Type,
) => {
  const { instance, replace, scopes = [] } = body;
  if (instance === caller.instance || instance === "public@web" || !requested(consent.scopes, scopes)) return null;
  const req = {
    instance,
    write: scopes.includes("write"),
    edit: scopes.includes("edit"),
    remoteMcp: true,
    ...(replace && { replace }),
  };
  if (!isGrantRequest(req)) return null;
  const code = randomBytes(32).toString("base64url");
  const key = claimKey(config, code, consent.client, consent.redirect, consent.challenge);
  await host.approveOAuth(key, req, caller.instance);
  return code;
};

export const reviewOAuth = async (config: OAuthConfig, host: Enrollment, caller: Caller, body: unknown) => {
  if (caller.kind !== "human" || !Schema.is(Review)(body)) return error("invalid_request");
  const consent = Option.getOrNull(parseConsent(open(config, "consent", body.request)));
  if (!consent || consent.expires <= Date.now()) return error("invalid_request");
  const { name, label, redirect, scopes, state } = consent;
  if (body.action === "review") return Response.json({ name, label, redirect, scopes });
  const url = new URL(redirect);
  if (state) url.searchParams.set("state", state);
  if (body.action === "deny") url.searchParams.set("error", "access_denied");
  else {
    const code = await grantAccess(config, host, caller, consent, body);
    if (!code) return error("invalid_scope");
    url.searchParams.set("code", code);
  }
  return Response.json({ redirect: url.href });
};

export const oauthChallenge = (resource: string) =>
  'Bearer resource_metadata="' + new URL(resource).origin + '/.well-known/oauth-protected-resource/mcp"';

export const oauthPaths = new Set([
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
  "/oauth/register",
  "/oauth/authorize",
  "/oauth/token",
]);

export const publicOAuth = async (
  config: OAuthConfig,
  host: Pick<Enrollment, "pollEnrollment">,
  method: string,
  url: URL,
  contentType: string,
  body: string,
) => {
  const issuer = new URL(config.resource).origin;
  switch (method + " " + url.pathname) {
    case "GET /.well-known/oauth-protected-resource/mcp":
    case "GET /.well-known/oauth-protected-resource":
      return Response.json({
        resource: config.resource,
        authorization_servers: [issuer],
        scopes_supported: AGENT_SCOPES,
        bearer_methods_supported: ["header"],
      });
    case "GET /.well-known/oauth-authorization-server":
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/oauth/authorize",
        token_endpoint: issuer + "/oauth/token",
        registration_endpoint: issuer + "/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: AGENT_SCOPES,
      });
    case "POST /oauth/register":
      return contentType === "application/json" ? register(config, body) : error("invalid_request");
    case "GET /oauth/authorize":
      return authorize(config, url.searchParams);
    case "POST /oauth/token":
      return contentType === "application/x-www-form-urlencoded"
        ? exchange(config, new URLSearchParams(body), host)
        : error("invalid_request");
    default:
      return new Response(null, { status: 405 });
  }
};
