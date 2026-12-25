import { Effect, Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { InstanceId } from "../../domain/board-ids.ts";
import { SCOPES, Scope } from "../../domain/board.ts";
import { isTailnetOrLoopbackIp, type LoginAllowlist } from "../../domain/env.ts";
import type { AuthStoreShape } from "../../ports/auth.ts";
import {
  type CommandRunner,
  defaultRunner,
  type WhoisPayload,
  instanceFromWhois,
  decodeWhois,
  WHOIS_CACHE_TTL_MS,
  normalizeIp,
} from "./whois.ts";

const HUMAN_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

const humanLogin = ({ Node, UserProfile }: WhoisPayload) =>
  Node?.Tags?.length ? undefined : UserProfile?.LoginName?.toLowerCase();

const isLoopback = (ip: string) => ip === "127.0.0.1" || ip === "::1";

const LOCAL_HUMAN: Caller = {
  kind: "human",
  instance: Schema.decodeSync(InstanceId)("local@loopback"),
  scopes: HUMAN_SCOPES,
};

export interface WhoisOptions {
  readonly tailscaleLogins?: LoginAllowlist;
  readonly tailscaleServe?: boolean;
  readonly exeDevEmails?: LoginAllowlist;
  readonly runCommand?: CommandRunner;
}

export const makeWhoisLookup = (options: WhoisOptions, now: () => number): AuthStoreShape["whois"] => {
  const runCommand = options.runCommand ?? defaultRunner;
  const whoisCache = new Map<string, { readonly caller: Caller; readonly expiresAt: number }>();
  const whoisInFlight = new Map<string, Promise<Caller | null>>();

  const allowedHuman = (payload: WhoisPayload, allowed = options.tailscaleLogins): Caller | null => {
    const login = humanLogin(payload);
    if (!login || !allowed?.has(login)) return null;
    const instance = "get" in allowed ? (allowed.get(login) ?? null) : instanceFromWhois(payload);
    return instance === null ? null : { kind: "human", instance, scopes: HUMAN_SCOPES };
  };

  const resolveWhois = (ip: string): Promise<Caller | null> => {
    const existing = whoisInFlight.get(ip);
    if (existing !== undefined) return existing;
    const pending = runCommand("tailscale", ["whois", "--json", ip])
      .then(
        (stdout) => Option.match(decodeWhois(stdout), { onNone: () => null, onSome: allowedHuman }),
        () => null,
      )
      .then((caller) => {
        if (caller !== null) whoisCache.set(ip, { caller, expiresAt: now() + WHOIS_CACHE_TTL_MS });
        return caller;
      })
      .finally(() => {
        whoisInFlight.delete(ip);
      });
    whoisInFlight.set(ip, pending);
    return pending;
  };

  const whoisTailnet = (ip: string): Effect.Effect<Caller | null> => {
    const cached = whoisCache.get(ip);
    if (cached !== undefined && cached.expiresAt > now()) return Effect.succeed(cached.caller);
    return Effect.promise(() => resolveWhois(ip));
  };

  return (rawIp, proxyLogin, viaServeSocket) =>
    Effect.suspend(() => {
      const ip = normalizeIp(rawIp);
      const UserProfile = { LoginName: proxyLogin?.trim() };
      if (viaServeSocket) return Effect.succeed(allowedHuman({ UserProfile }));
      if (!isLoopback(ip)) return isTailnetOrLoopbackIp(ip) ? whoisTailnet(ip) : Effect.succeed(null);
      if (options.exeDevEmails?.size)
        return Effect.succeed(allowedHuman({ UserProfile, Node: { ComputedName: "exe-dev" } }, options.exeDevEmails));
      if (options.tailscaleServe) return Effect.succeed(allowedHuman({ UserProfile }));
      return Effect.succeed(proxyLogin === undefined ? LOCAL_HUMAN : null);
    });
};
