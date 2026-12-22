import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { Effect, Layer, Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { InstanceId, SCOPES, Scope, parseInstanceId } from "../../domain/board.ts";
import { isTailnetOrLoopbackIp, type LoginAllowlist } from "../../domain/env.ts";
import { approvalTime, directGrant, reviewedGrant } from "./grant.ts";
import { agentToken, createTicket, isMcpToken, isOAuthDelivery, MAX_PENDING_ENROLLMENTS } from "./enrollment.ts";
import {
  AuthStore,
  type AgentGrant,
  type Approval,
  type AuthStoreShape,
  type EnrollmentStatus,
  type EnrollmentTicket,
} from "../../ports/auth.ts";
import { BadRequestError, ConflictError, NotFoundError, UnavailableError } from "../../ports/errors.ts";

const execFileAsync = promisify(execFile);

const ENROLL_RETRY_AFTER_SECONDS = 60;
/** Tailscale WhoIs identity cache TTL for positive lookups. */
const WHOIS_CACHE_TTL_MS = 30 * 1000;

const HUMAN_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

const LOCAL_HUMAN: Caller = {
  kind: "human",
  instance: Schema.decodeSync(InstanceId)("local@loopback"),
  scopes: HUMAN_SCOPES,
};

const Enrollment = Schema.Struct({
  enrollmentId: Schema.String,
  userCode: Schema.String,
  instance: InstanceId,
  host: Schema.optionalKey(Schema.String),
  requestedScopes: Schema.optionalKey(Schema.Array(Scope)),
  status: Schema.Literals(["pending", "approved", "claimed", "denied"]),
  approvedBy: Schema.optionalKey(InstanceId),
  expiresAt: Schema.String,
});
type Enrollment = typeof Enrollment.Type;

const StoredGrant = Schema.Struct({
  apiOnly: Schema.optionalKey(Schema.Boolean),
  remoteMcp: Schema.optionalKey(Schema.Boolean),
  instance: InstanceId,
  scopes: Schema.Array(Scope),
  approvedBy: InstanceId,
  approvedAt: Schema.String,
  tokenHash: Schema.String,
});
type StoredGrant = typeof StoredGrant.Type;

const AuthFile = Schema.Struct({ enrollments: Schema.Array(Enrollment), grants: Schema.Array(StoredGrant) });
type AuthFile = typeof AuthFile.Type;
/** Requests last ten minutes, so an upgrade drops any the current shape cannot read. Grants must always load. */
const StoredFile = Schema.Struct({ enrollments: Schema.Array(Schema.Unknown), grants: Schema.Array(StoredGrant) });
const isStoredEnrollment = Schema.is(Enrollment);

const WhoisPayload = Schema.Struct({
  Node: Schema.optional(
    Schema.Struct({
      Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      ComputedName: Schema.optional(Schema.String),
      Hostinfo: Schema.optional(Schema.Struct({ Hostname: Schema.optional(Schema.String) })),
    }),
  ),
  UserProfile: Schema.optional(Schema.Struct({ LoginName: Schema.optional(Schema.String) })),
});
type WhoisPayload = typeof WhoisPayload.Type;

export type CommandRunner = (file: string, args: ReadonlyArray<string>) => Promise<string>;

export interface AuthStoreOptions {
  /** `<boardDir>/auth.json`; omit to keep enrollments and grants in memory only. */
  readonly persistPath?: string;
  /** Origin prefixed to `/login?code=...`, e.g. `http://desk.tailnet.ts.net:4242`. */
  readonly approveBaseUrl?: string;
  /** Maximum active pending enrollments kept in memory / `auth.json` (default `MAX_PENDING_ENROLLMENTS`). */
  readonly maxPendingEnrollments?: number;
  readonly tailscaleLogins?: LoginAllowlist;
  readonly tailscaleServe?: boolean;
  /** exe.dev accounts accepted from its HTTPS proxy; non-empty makes loopback require one, like `tailscaleServe`. */
  readonly exeDevEmails?: LoginAllowlist;
  readonly runCommand?: CommandRunner;
  readonly now?: () => number;
}

const defaultRunner: CommandRunner = async (file, args) => (await execFileAsync(file, [...args])).stdout;

const grantChanged = () =>
  new ConflictError({
    message: "Reserved identity or grant changed. Refresh before replacing.",
    currentBaseVersion: null,
  });

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

const toAgentGrant = (grant: StoredGrant): AgentGrant => ({
  ...(grant.apiOnly ? { apiOnly: true } : {}),
  ...(grant.remoteMcp ? { remoteMcp: true } : {}),
  instance: grant.instance,
  scopes: grant.scopes,
  approvedBy: grant.approvedBy,
  approvedAt: grant.approvedAt,
});

interface IndexedGrant {
  readonly hashBuf: Buffer;
  readonly caller: Caller;
}

const toIndexedGrant = (grant: StoredGrant): IndexedGrant => ({
  hashBuf: Buffer.from(grant.tokenHash, "hex"),
  caller: {
    kind: "agent",
    instance: grant.instance,
    scopes: new Set(grant.scopes),
    ...(grant.apiOnly ? { apiOnly: true } : {}),
    ...(grant.remoteMcp ? { remoteMcp: true } : {}),
  },
});

const hashMatches = (stored: Buffer, presented: Buffer): boolean =>
  stored.length === presented.length && timingSafeEqual(stored, presented);

const slug = (raw: string, max: number): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, max);

const nodeNameOf = (node: WhoisPayload["Node"]): string => node?.ComputedName ?? node?.Hostinfo?.Hostname ?? "tailnet";

/** `alice@github` on node `macbook-pro.tail1234.ts.net` becomes `alice@macbook-pro`; tagged devices are not humans. */
export const instanceFromWhois = (payload: WhoisPayload): InstanceId | null => {
  const login = payload.UserProfile?.LoginName ?? "";
  if (login === "tagged-devices" || payload.Node?.Tags?.length) return null;
  const [user = ""] = login.split("@");
  const [host = ""] = nodeNameOf(payload.Node).split(".");
  return parseInstanceId(`${slug(user, 32)}@${slug(host, 64)}`);
};

const decodeWhois = Schema.decodeUnknownOption(Schema.fromJsonString(WhoisPayload));

const normalizeIp = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");

const loadFile = (path: string | undefined): AuthFile => {
  if (path === undefined || !existsSync(path)) return { enrollments: [], grants: [] };
  const file = Schema.decodeUnknownSync(Schema.fromJsonString(StoredFile))(readFileSync(path, "utf8"));
  return { grants: file.grants, enrollments: file.enrollments.filter(isStoredEnrollment) };
};

/** Device-code enrollment, one-time token delivery, hashed bearer grants, and Tailscale WhoIs humans. */
export const makeAuthStore = (options: AuthStoreOptions = {}): AuthStoreShape => {
  const now = options.now ?? Date.now;
  const runCommand = options.runCommand ?? defaultRunner;
  const approveBase = options.approveBaseUrl ?? "";
  const maxPending = options.maxPendingEnrollments ?? MAX_PENDING_ENROLLMENTS;
  const loaded = loadFile(options.persistPath);
  let enrollments = new Map(loaded.enrollments.map((e) => [e.enrollmentId, e]));
  const grants = new Map(loaded.grants.map((g) => [g.instance, g]));
  const bearerIndex = new Map(loaded.grants.map((g) => [g.tokenHash, toIndexedGrant(g)]));
  const whoisCache = new Map<string, { readonly caller: Caller; readonly expiresAt: number }>();
  const whoisInFlight = new Map<string, Promise<Caller | null>>();

  const persist = (nextEnrollments: typeof enrollments, nextGrants = grants): void => {
    if (options.persistPath === undefined) return;
    const tmp = `${options.persistPath}.${randomBytes(8).toString("hex")}.tmp`;
    const file: AuthFile = { enrollments: [...nextEnrollments.values()], grants: [...nextGrants.values()] };
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    try {
      renameSync(tmp, options.persistPath);
    } catch (err) {
      rmSync(tmp);
      throw err;
    }
  };

  const isOpenFor = (instance: InstanceId) => (e: Enrollment) =>
    e.instance === instance && (e.status === "approved" || e.status === "pending");

  /** Changing an identity's grant closes its other requests, so none can replace the new one unseen. */
  const retireRequests = (instance: InstanceId) => {
    const next = new Map(enrollments);
    for (const entry of [...next.values()].filter(isOpenFor(instance)))
      next.set(entry.enrollmentId, { ...entry, status: "denied" });
    return next;
  };

  const saveGrant = (details: Omit<AgentGrant, "approvedAt">, token: string, claimed?: Enrollment): AgentGrant => {
    const previous = grants.get(details.instance);
    const approvedAt = approvalTime(now(), previous?.approvedAt);
    const grant = { ...details, approvedAt, tokenHash: sha256(token).toString("hex") };
    const next = retireRequests(grant.instance);
    if (claimed) next.set(claimed.enrollmentId, { ...claimed, status: "claimed" });
    persist(next, new Map(grants).set(grant.instance, grant));
    enrollments = next;
    if (previous !== undefined) bearerIndex.delete(previous.tokenHash);
    grants.set(grant.instance, grant);
    bearerIndex.set(grant.tokenHash, toIndexedGrant(grant));
    return toAgentGrant(grant);
  };

  /** Also cancels an approval nobody collected. The token stops working at once. The grant stays listed until the save lands, so a failed revoke can be retried. */
  const deleteGrant = (instance: InstanceId): boolean => {
    const existing = grants.get(instance);
    if (existing === undefined && ![...enrollments.values()].some(isOpenFor(instance))) return false;
    if (existing) bearerIndex.delete(existing.tokenHash);
    const remaining = new Map(grants);
    remaining.delete(instance);
    const next = retireRequests(instance);
    persist(next, remaining);
    enrollments = next;
    grants.delete(instance);
    return true;
  };

  const isExpired = (enrollment: Enrollment): boolean => Date.parse(enrollment.expiresAt) <= now();

  const isActivePending = (enrollment: Enrollment): boolean =>
    enrollment.status === "pending" && !isExpired(enrollment);

  const pruneExpired = (): void => {
    for (const [id, enrollment] of enrollments) {
      if (isExpired(enrollment)) enrollments.delete(id);
    }
  };

  const update = (enrollment: Enrollment): void => {
    const next = new Map(enrollments);
    next.set(enrollment.enrollmentId, enrollment);
    persist(next);
    enrollments = next;
  };

  const claim = (enrollment: Enrollment, approvedBy: InstanceId): EnrollmentStatus => {
    const { enrollmentId, instance, requestedScopes: scopes = [] } = enrollment;
    const token = agentToken(enrollmentId);
    const remote = isOAuthDelivery(enrollmentId) ? { remoteMcp: true } : {};
    saveGrant({ instance, scopes, approvedBy, ...remote }, token, enrollment);
    return { status: "approved", token, instance, scopes };
  };

  /** Only the latest approval for an identity can be collected. */
  const approveDelivery = (enrollment: Enrollment, { scopes, approvedBy }: Approval) => {
    const next = retireRequests(enrollment.instance);
    next.set(enrollment.enrollmentId, { ...enrollment, requestedScopes: scopes, approvedBy, status: "approved" });
    persist(next);
    enrollments = next;
  };

  const pendingByCode = (raw: string) => {
    const code = raw.trim().toUpperCase();
    return [...enrollments.values()].find((e) => e.userCode === code && isActivePending(e));
  };

  const statusOf = (enrollment: Enrollment): EnrollmentStatus => {
    if (isExpired(enrollment)) return { status: "expired" };
    if (enrollment.status !== "approved") return { status: enrollment.status };
    return enrollment.approvedBy ? claim(enrollment, enrollment.approvedBy) : { status: "denied" };
  };

  const allowedHuman = (payload: WhoisPayload, allowed = options.tailscaleLogins): Caller | null => {
    const login = payload.UserProfile?.LoginName?.toLowerCase();
    if (!login || !allowed?.has(login) || payload.Node?.Tags?.length) return null;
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

  return {
    pending: () =>
      Effect.sync(() =>
        [...enrollments.values()]
          .filter(isActivePending)
          .map(({ instance, userCode, host, requestedScopes, expiresAt }) => ({
            instance,
            userCode,
            host: host ?? "unknown",
            requestedScopes: requestedScopes ?? [],
            expiresAt,
          })),
      ),
    deny: (code) =>
      Effect.sync(() => {
        const enrollment = pendingByCode(code);
        if (enrollment === undefined) return false;
        update({ ...enrollment, status: "denied" });
        return true;
      }),
    enroll: (req) =>
      Effect.suspend((): Effect.Effect<EnrollmentTicket, ConflictError | UnavailableError> => {
        pruneExpired();
        const instance = Schema.decodeSync(InstanceId)(`${req.name}@${req.label}`);
        const pending = [...enrollments.values()].filter(isActivePending);
        if (pending.some((e) => e.instance === instance)) {
          return Effect.fail(
            new ConflictError({ message: `${instance} already has a pending enrollment`, currentBaseVersion: null }),
          );
        }
        if (pending.length >= maxPending) {
          return Effect.fail(
            new UnavailableError({
              message: `pending enrollment cap (${maxPending}) reached`,
              retryAfterSeconds: ENROLL_RETRY_AFTER_SECONDS,
            }),
          );
        }
        const ticket = createTicket(approveBase, now());
        const { enrollmentId, userCode, expiresAt } = ticket;
        update({
          enrollmentId,
          userCode,
          expiresAt,
          instance,
          host: req.host,
          requestedScopes: req.requestedScopes,
          status: "pending",
        });
        return Effect.succeed(ticket);
      }),
    pollEnrollment: (enrollmentId) =>
      Effect.suspend(() => {
        const enrollment = enrollments.get(enrollmentId);
        return enrollment === undefined
          ? Effect.fail(new NotFoundError({ message: "Unknown or expired enrollment" }))
          : Effect.succeed(statusOf(enrollment));
      }),
    approve: (userCode, scopes, approver) =>
      Effect.suspend((): Effect.Effect<Approval, BadRequestError | NotFoundError> => {
        pruneExpired();
        const enrollment = pendingByCode(userCode);
        if (enrollment === undefined) {
          return Effect.fail(
            new NotFoundError({ message: `no pending enrollment for code ${userCode.trim().toUpperCase()}` }),
          );
        }
        const details = reviewedGrant(enrollment.instance, enrollment.requestedScopes ?? [], scopes, approver);
        if (!details)
          return Effect.fail(
            new BadRequestError({ message: "Reserved identity or invalid requested scopes", issues: [] }),
          );
        approveDelivery(enrollment, details);
        return Effect.succeed(details);
      }),
    approveOAuth: (enrollmentId, req, approver) =>
      Effect.suspend(() => {
        pruneExpired();
        const details = directGrant(req, approver, grants.get(req.instance)?.approvedAt);
        if (!details) return Effect.fail(grantChanged());
        const ticket = createTicket(approveBase, now());
        approveDelivery({ ...ticket, enrollmentId, instance: req.instance, status: "pending" }, details);
        return Effect.void;
      }),
    issue: (req, approver) =>
      Effect.suspend(() => {
        const details = directGrant(req, approver, grants.get(req.instance)?.approvedAt);
        if (!details) return Effect.fail(grantChanged());
        const token = agentToken();
        return Effect.succeed({ ...saveGrant(details, token), token });
      }),
    revoke: (instance) => Effect.sync(() => deleteGrant(instance)),
    listGrants: () => Effect.sync(() => [...grants.values()].map(toAgentGrant)),
    verifyBearer: (token, oauthMcp) =>
      Effect.sync(() => {
        if (token === "" || bearerIndex.size === 0 || (!oauthMcp && isMcpToken(token))) return null;
        const presented = sha256(token);
        const entry = bearerIndex.get(presented.toString("hex"));
        return entry !== undefined && hashMatches(entry.hashBuf, presented) ? entry.caller : null;
      }),
    whois: (rawIp, proxyLogin, viaServeSocket) =>
      Effect.suspend(() => {
        const ip = normalizeIp(rawIp);
        const UserProfile = { LoginName: proxyLogin?.trim() };
        if (viaServeSocket) return Effect.succeed(allowedHuman({ UserProfile }));
        if (ip !== "127.0.0.1" && ip !== "::1")
          return isTailnetOrLoopbackIp(ip) ? whoisTailnet(ip) : Effect.succeed(null);
        if (options.exeDevEmails?.size)
          return Effect.succeed(allowedHuman({ UserProfile, Node: { ComputedName: "exe-dev" } }, options.exeDevEmails));
        if (options.tailscaleServe) return Effect.succeed(allowedHuman({ UserProfile }));
        return Effect.succeed(proxyLogin === undefined ? LOCAL_HUMAN : null);
      }),
  };
};

export const AuthStoreLayer = (options: AuthStoreOptions = {}): Layer.Layer<AuthStore> =>
  Layer.sync(AuthStore, () => makeAuthStore(options));
