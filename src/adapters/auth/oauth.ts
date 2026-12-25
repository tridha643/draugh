import { randomBytes } from "node:crypto";
import { Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { AGENT_SCOPES, BUILT_IN_INSTANCES } from "../../domain/permissions.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import { isGrantRequest, oauthDelivery } from "./enrollment.ts";
import {
  Consent,
  type OAuthConfig,
  validTarget,
  oauthError,
  queryParam,
  parseRegistration,
  openPayload,
  sameCallback,
  requestScopes,
  sealPayload,
  signValue,
  challengeOf,
  registerClient,
} from "./oauth-client.ts";

const Review = Schema.Struct({
  request: Schema.String,
  action: Schema.Literals(["review", "approve", "deny"]),
  instance: Schema.optionalKey(Schema.String),
  scopes: Schema.optionalKey(Schema.Array(Schema.Literals(AGENT_SCOPES))),
  replace: Schema.optionalKey(Schema.String),
});
type Enrollment = Pick<AuthHandlers, "approveOAuth" | "pollEnrollment">;

const parseConsent = Schema.decodeUnknownOption(Schema.fromJsonString(Consent));

const authorize = (config: OAuthConfig, params: URLSearchParams) => {
  if (!validTarget(config, params) || params.get("response_type") !== "code") return oauthError("invalid_request");
  const client = queryParam(params, "client_id");
  const registration = Option.getOrNull(parseRegistration(openPayload(config, "client", client)));
  const redirect = queryParam(params, "redirect_uri");
  if (!registration?.redirect_uris.some((uri) => sameCallback(uri, redirect))) return oauthError("invalid_client");
  return redirectToReview(config, params, client, redirect, registration.client_name ?? "MCP client");
};

const redirectToReview = (
  config: OAuthConfig,
  params: URLSearchParams,
  client: string,
  redirect: string,
  name: string,
) => {
  const challenge = queryParam(params, "code_challenge");
  const state = queryParam(params, "state");
  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge) || state.length > 1024)
    return oauthError("invalid_request");
  const scopes = requestScopes(params.get("scope"));
  if (!scopes) return oauthError("invalid_scope");
  const label = params.get("label") ?? params.get("name") ?? "";
  const request = sealPayload(config, "consent", {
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

const claimKey = (config: OAuthConfig, code: string, client: string, redirect: string, challenge: string) =>
  oauthDelivery(signValue(config, "claim", JSON.stringify([code, client, redirect, challenge])));

const exchange = async (config: OAuthConfig, params: URLSearchParams, host: Pick<Enrollment, "pollEnrollment">) => {
  if (!validTarget(config, params) || params.get("grant_type") !== "authorization_code")
    return oauthError("invalid_request");
  const verifier = queryParam(params, "code_verifier");
  const code = queryParam(params, "code");
  if (!/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) || !/^[\w-]{43}$/.test(code)) return oauthError("invalid_grant");
  const key = claimKey(
    config,
    code,
    queryParam(params, "client_id"),
    queryParam(params, "redirect_uri"),
    challengeOf(verifier),
  );
  const grant = await host.pollEnrollment(key).catch(() => null);
  if (grant?.status !== "approved") return oauthError("invalid_grant");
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
): Promise<string | null> => {
  const { instance, replace, scopes = [] } = body;
  if (instance === caller.instance || BUILT_IN_INSTANCES.has(instance) || !requested(consent.scopes, scopes))
    return null;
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
  if (caller.kind !== "human" || !Schema.is(Review)(body)) return oauthError("invalid_request");
  const consent = Option.getOrNull(parseConsent(openPayload(config, "consent", body.request)));
  if (!consent || consent.expires <= Date.now()) return oauthError("invalid_request");
  const { name, label, redirect, scopes, state } = consent;
  if (body.action === "review") return Response.json({ name, label, redirect, scopes });
  const url = new URL(redirect);
  if (state) url.searchParams.set("state", state);
  if (body.action === "deny") url.searchParams.set("error", "access_denied");
  else {
    const code = await grantAccess(config, host, caller, consent, body);
    if (code === null) return oauthError("invalid_scope");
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
      return contentType === "application/json" ? registerClient(config, body) : oauthError("invalid_request");
    case "GET /oauth/authorize":
      return authorize(config, url.searchParams);
    case "POST /oauth/token":
      return contentType === "application/x-www-form-urlencoded"
        ? exchange(config, new URLSearchParams(body), host)
        : oauthError("invalid_request");
    default:
      return new Response(null, { status: 405 });
  }
};
