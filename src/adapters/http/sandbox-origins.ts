import type { IncomingMessage } from "node:http";
import { validatedHost } from "./access.ts";
import type { SandboxServerDeps } from "./sandbox.ts";
import { allowedParentOrigins } from "./sandbox-csp.ts";

const LOOPBACK_HOSTS: ReadonlyArray<string> = ["127.0.0.1", "localhost"];

const isLoopbackPeer = (rawIp: string | undefined): boolean => {
  const ip = (rawIp ?? "").trim().toLowerCase();
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
};

interface SandboxOriginRequest {
  readonly headers: IncomingMessage["headers"];
  readonly socket: { readonly remoteAddress?: string | undefined };
}

const forwardedHttps = (req: SandboxOriginRequest, trustProxy: boolean): boolean => {
  if (!trustProxy && !isLoopbackPeer(req.socket.remoteAddress)) return false;
  const raw = req.headers["x-forwarded-proto"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return first !== undefined && first.split(",", 1)[0]?.trim().toLowerCase() === "https";
};

const loopbackSiblings = (main: URL, portSuffix: string): ReadonlyArray<string> =>
  LOOPBACK_HOSTS.map((alias) => `${main.protocol}//${alias}${portSuffix}`);

const requestSiblingOrigins = (
  req: SandboxOriginRequest,
  main: URL,
  portSuffix: string,
  trustProxy: boolean,
): ReadonlyArray<string> => {
  const forwardedHost = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwardedHost ?? validatedHost(req.headers.host);
  const hostUrl = host === null ? null : URL.parse(`http://${host}`);
  if (hostUrl === null) return [];
  if (!forwardedHttps(req, trustProxy)) return [`${main.protocol}//${hostUrl.hostname}${portSuffix}`];
  return [`https://${hostUrl.hostname}${portSuffix}`, `https://${hostUrl.hostname}`];
};

export const requestParentOrigins = (
  req: SandboxOriginRequest,
  deps: Pick<SandboxServerDeps, "mainOrigin" | "allowedParentOrigins" | "trustProxy">,
): ReadonlyArray<string> => {
  const base = deps.allowedParentOrigins ?? [];
  const main = URL.parse(deps.mainOrigin);
  if (main === null) return base;
  const loopbackMain = LOOPBACK_HOSTS.includes(main.hostname.toLowerCase());
  const trustProxy = deps.trustProxy === true;
  if (!loopbackMain && !trustProxy) return base;
  const portSuffix = main.port === "" ? "" : `:${main.port}`;
  const extra = [
    ...base,
    ...(loopbackMain ? loopbackSiblings(main, portSuffix) : []),
    ...requestSiblingOrigins(req, main, portSuffix, trustProxy),
  ];
  return allowedParentOrigins(deps.mainOrigin, extra).slice(1);
};
