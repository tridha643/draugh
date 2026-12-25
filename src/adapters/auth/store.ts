import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { Effect, Layer, Schema } from "effect";
import { InstanceId } from "../../domain/board-ids.ts";
import {
  AuthStore,
  type AgentGrant,
  type Approval,
  type AuthStoreShape,
  type EnrollmentStatus,
  type EnrollmentTicket,
} from "../../ports/auth.ts";
import { BadRequestError, ConflictError, NotFoundError, UnavailableError } from "../../ports/errors.ts";
import { approvalTime, directGrant, reviewedGrant } from "./grant.ts";
import { agentToken, createTicket, isMcpToken, isOAuthDelivery, MAX_PENDING_ENROLLMENTS } from "./enrollment.ts";
import {
  loadFile,
  toIndexedGrant,
  type AuthFile,
  type Enrollment,
  tokenHash,
  toAgentGrant,
  grantChanged,
  hashMatches,
} from "./auth-file.ts";
import { type WhoisOptions, makeWhoisLookup } from "./whois-lookup.ts";

const ENROLL_RETRY_AFTER_SECONDS = 60;

export interface AuthStoreOptions extends WhoisOptions {
  readonly persistPath?: string;
  readonly approveBaseUrl?: string;
  readonly maxPendingEnrollments?: number;
  readonly now?: () => number;
}

export const makeAuthStore = (options: AuthStoreOptions = {}): AuthStoreShape => {
  const now = options.now ?? Date.now;
  const approveBase = options.approveBaseUrl ?? "";
  const maxPending = options.maxPendingEnrollments ?? MAX_PENDING_ENROLLMENTS;
  const loaded = loadFile(options.persistPath);
  let enrollments = new Map(loaded.enrollments.map((e) => [e.enrollmentId, e]));
  const grants = new Map(loaded.grants.map((g) => [g.instance, g]));
  const bearerIndex = new Map(loaded.grants.map((g) => [g.tokenHash, toIndexedGrant(g)]));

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

  const retireRequests = (instance: InstanceId) => {
    const next = new Map(enrollments);
    for (const entry of [...next.values()].filter(isOpenFor(instance)))
      next.set(entry.enrollmentId, { ...entry, status: "denied" });
    return next;
  };

  const saveGrant = (details: Omit<AgentGrant, "approvedAt">, token: string, claimed?: Enrollment): AgentGrant => {
    const previous = grants.get(details.instance);
    const approvedAt = approvalTime(now(), previous?.approvedAt);
    const grant = { ...details, approvedAt, tokenHash: tokenHash(token).toString("hex") };
    const next = retireRequests(grant.instance);
    if (claimed) next.set(claimed.enrollmentId, { ...claimed, status: "claimed" });
    persist(next, new Map(grants).set(grant.instance, grant));
    enrollments = next;
    if (previous !== undefined) bearerIndex.delete(previous.tokenHash);
    grants.set(grant.instance, grant);
    bearerIndex.set(grant.tokenHash, toIndexedGrant(grant));
    return toAgentGrant(grant);
  };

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
        const presented = tokenHash(token);
        const entry = bearerIndex.get(presented.toString("hex"));
        return entry !== undefined && hashMatches(entry.hashBuf, presented) ? entry.caller : null;
      }),
    isRevoked: ({ instance, grantedAt }) => grantedAt !== undefined && grants.get(instance)?.approvedAt !== grantedAt,
    whois: makeWhoisLookup(options, now),
  };
};

export const AuthStoreLayer = (options: AuthStoreOptions = {}): Layer.Layer<AuthStore> =>
  Layer.sync(AuthStore, () => makeAuthStore(options));
