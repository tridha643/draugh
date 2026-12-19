import { execFile } from "node:child_process";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { Effect, Layer, Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { InstanceId, SCOPES, Scope, parseInstanceId } from "../../domain/board.ts";
import { isTailnetOrLoopbackIp } from "../../domain/env.ts";
import { MAX_PENDING_ENROLLMENTS } from "../../domain/limits.ts";
import {
  AuthStore,
  type AgentGrant,
  type AuthStoreShape,
  type EnrollmentStatus,
  type EnrollmentTicket,
} from "../../ports/auth.ts";
import { ConflictError, NotFoundError, UnavailableError } from "../../ports/errors.ts";

const execFileAsync = promisify(execFile);

/** Device codes stay valid for ten minutes. */
const ENROLLMENT_TTL_MS = 10 * 60 * 1000;
const ENROLL_RETRY_AFTER_SECONDS = 60;
/** Tailscale WhoIs identity cache TTL for positive lookups. */
const WHOIS_CACHE_TTL_MS = 30 * 1000;
/** No 0/O or 1/I so codes survive being read aloud. */
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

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
  status: Schema.Literals(["pending", "approved", "claimed"]),
  token: Schema.NullOr(Schema.String),
  expiresAt: Schema.String,
});
type Enrollment = typeof Enrollment.Type;

const StoredGrant = Schema.Struct({
  instance: InstanceId,
  scopes: Schema.Array(Scope),
  approvedBy: InstanceId,
  approvedAt: Schema.String,
  tokenHash: Schema.String,
});
type StoredGrant = typeof StoredGrant.Type;

const AuthFile = Schema.Struct({ enrollments: Schema.Array(Enrollment), grants: Schema.Array(StoredGrant) });
type AuthFile = typeof AuthFile.Type;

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
  /** Origin prefixed to `/approve?code=...`, e.g. `http://desk.tailnet.ts.net:4242`. */
  readonly approveBaseUrl?: string;
  /** Maximum active pending enrollments kept in memory / `auth.json` (default `MAX_PENDING_ENROLLMENTS`). */
  readonly maxPendingEnrollments?: number;
  readonly tailscaleLogins?: ReadonlySet<string>;
  readonly tailscaleServe?: boolean;
  /** exe.dev accounts accepted from its HTTPS proxy; non-empty makes loopback require one, like `tailscaleServe`. */
  readonly exeDevEmails?: ReadonlySet<string>;
  readonly runCommand?: CommandRunner;
  readonly now?: () => number;
}

const defaultRunner: CommandRunner = async (file, args) => (await execFileAsync(file, [...args])).stdout;

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

const makeUserCode = (): string => {
  const letters = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
  return `${letters}-${String(randomInt(10_000)).padStart(4, "0")}`;
};

const toAgentGrant = (grant: StoredGrant): AgentGrant => ({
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
  caller: { kind: "agent", instance: grant.instance, scopes: new Set(grant.scopes) },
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

const loadFile = (path: string | undefined): AuthFile =>
  path !== undefined && existsSync(path)
    ? Schema.decodeUnknownSync(Schema.fromJsonString(AuthFile))(readFileSync(path, "utf8"))
    : { enrollments: [], grants: [] };

/** Device-code enrollment, one-time token delivery, hashed bearer grants, and Tailscale WhoIs humans. */
export const makeAuthStore = (options: AuthStoreOptions = {}): AuthStoreShape => {
  const now = options.now ?? Date.now;
  const runCommand = options.runCommand ?? defaultRunner;
  const approveBase = options.approveBaseUrl ?? "";
  const maxPending = options.maxPendingEnrollments ?? MAX_PENDING_ENROLLMENTS;
  const loaded = loadFile(options.persistPath);
  const enrollments = new Map(loaded.enrollments.map((e) => [e.enrollmentId, e]));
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

  const setGrant = (grant: StoredGrant): void => {
    const previous = grants.get(grant.instance);
    if (previous !== undefined) bearerIndex.delete(previous.tokenHash);
    grants.set(grant.instance, grant);
    bearerIndex.set(grant.tokenHash, toIndexedGrant(grant));
  };

  /** The token stops working at once. The grant stays listed until the save lands, so a failed revoke can be retried. */
  const deleteGrant = (instance: InstanceId): boolean => {
    const existing = grants.get(instance);
    if (existing === undefined) return false;
    bearerIndex.delete(existing.tokenHash);
    const remaining = new Map(grants);
    remaining.delete(instance);
    persist(enrollments, remaining);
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

  const pendingCount = (): number => [...enrollments.values()].filter(isActivePending).length;

  const update = (enrollment: Enrollment): void => {
    persist(new Map(enrollments).set(enrollment.enrollmentId, enrollment));
    enrollments.set(enrollment.enrollmentId, enrollment);
  };

  const claim = (enrollment: Enrollment): EnrollmentStatus => {
    const grant = grants.get(enrollment.instance);
    update({ ...enrollment, status: "claimed", token: null });
    if (grant === undefined || enrollment.token === null) return { status: "claimed" };
    return { status: "approved", token: enrollment.token, instance: grant.instance, scopes: grant.scopes };
  };

  const statusOf = (enrollment: Enrollment): EnrollmentStatus => {
    if (enrollment.status === "approved") return claim(enrollment);
    if (enrollment.status === "pending" && isExpired(enrollment)) return { status: "expired" };
    return { status: enrollment.status };
  };

  const allowedHuman = (payload: WhoisPayload, allowed = options.tailscaleLogins): Caller | null => {
    const login = payload.UserProfile?.LoginName;
    if (!login || !allowed?.has(login.toLowerCase())) return null;
    const instance = instanceFromWhois(payload);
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
    enroll: (req) =>
      Effect.suspend((): Effect.Effect<EnrollmentTicket, ConflictError | UnavailableError> => {
        pruneExpired();
        const instance = Schema.decodeSync(InstanceId)(`${req.name}@${req.label}`);
        if ([...enrollments.values()].some((e) => e.instance === instance && isActivePending(e))) {
          return Effect.fail(
            new ConflictError({ message: `${instance} already has a pending enrollment`, currentBaseVersion: null }),
          );
        }
        if (pendingCount() >= maxPending) {
          return Effect.fail(
            new UnavailableError({
              message: `pending enrollment cap (${maxPending}) reached`,
              retryAfterSeconds: ENROLL_RETRY_AFTER_SECONDS,
            }),
          );
        }
        const enrollment: Enrollment = {
          enrollmentId: randomBytes(16).toString("hex"),
          userCode: makeUserCode(),
          instance,
          status: "pending",
          token: null,
          expiresAt: new Date(now() + ENROLLMENT_TTL_MS).toISOString(),
        };
        update(enrollment);
        return Effect.succeed({
          enrollmentId: enrollment.enrollmentId,
          userCode: enrollment.userCode,
          approveUrl: `${approveBase}/approve?code=${enrollment.userCode}`,
          expiresAt: enrollment.expiresAt,
        });
      }),
    pollEnrollment: (enrollmentId) =>
      Effect.suspend(() => {
        const enrollment = enrollments.get(enrollmentId);
        return enrollment === undefined
          ? Effect.fail(new NotFoundError({ message: `unknown enrollment ${enrollmentId}` }))
          : Effect.succeed(statusOf(enrollment));
      }),
    approve: (userCode, scopes, approver) =>
      Effect.suspend(() => {
        pruneExpired();
        const code = userCode.trim().toUpperCase();
        const enrollment = [...enrollments.values()].find((e) => e.userCode === code && isActivePending(e));
        if (enrollment === undefined) {
          return Effect.fail(new NotFoundError({ message: `no pending enrollment for code ${code}` }));
        }
        const token = randomBytes(32).toString("hex");
        const grant: StoredGrant = {
          instance: enrollment.instance,
          scopes: [...new Set(scopes)],
          approvedBy: approver,
          approvedAt: new Date(now()).toISOString(),
          tokenHash: sha256(token).toString("hex"),
        };
        setGrant(grant);
        update({ ...enrollment, status: "approved", token });
        return Effect.succeed(toAgentGrant(grant));
      }),
    revoke: (instance) => Effect.sync(() => deleteGrant(instance)),
    listGrants: () => Effect.sync(() => [...grants.values()].map(toAgentGrant)),
    verifyBearer: (token) =>
      Effect.sync(() => {
        if (token === "" || bearerIndex.size === 0) return null;
        const presented = sha256(token);
        const entry = bearerIndex.get(presented.toString("hex"));
        return entry !== undefined && hashMatches(entry.hashBuf, presented) ? entry.caller : null;
      }),
    whois: (rawIp, proxyLogin) =>
      Effect.suspend(() => {
        const ip = normalizeIp(rawIp);
        if (ip !== "127.0.0.1" && ip !== "::1")
          return isTailnetOrLoopbackIp(ip) ? whoisTailnet(ip) : Effect.succeed(null);
        const UserProfile = { LoginName: proxyLogin?.trim() };
        if (options.exeDevEmails?.size)
          return Effect.succeed(allowedHuman({ UserProfile, Node: { ComputedName: "exe-dev" } }, options.exeDevEmails));
        if (options.tailscaleServe) return Effect.succeed(allowedHuman({ UserProfile }));
        return Effect.succeed(proxyLogin === undefined ? LOCAL_HUMAN : null);
      }),
  };
};

export const AuthStoreLayer = (options: AuthStoreOptions = {}): Layer.Layer<AuthStore> =>
  Layer.sync(AuthStore, () => makeAuthStore(options));
