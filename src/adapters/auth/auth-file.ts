import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { InstanceId } from "../../domain/board-ids.ts";
import { Scope } from "../../domain/board.ts";
import { BUILT_IN_INSTANCES } from "../../domain/permissions.ts";
import type { AgentGrant } from "../../ports/auth.ts";
import { ConflictError } from "../../ports/errors.ts";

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
export type Enrollment = typeof Enrollment.Type;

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
export type AuthFile = typeof AuthFile.Type;
const StoredFile = Schema.Struct({ enrollments: Schema.Array(Schema.Unknown), grants: Schema.Array(StoredGrant) });
const isStoredEnrollment = Schema.is(Enrollment);

export const grantChanged = () =>
  new ConflictError({
    message: "Reserved identity or grant changed. Refresh before replacing.",
    currentBaseVersion: null,
  });

export const tokenHash = (text: string): Buffer => createHash("sha256").update(text).digest();

export const toAgentGrant = (grant: StoredGrant): AgentGrant => ({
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

export const toIndexedGrant = (grant: StoredGrant): IndexedGrant => ({
  hashBuf: Buffer.from(grant.tokenHash, "hex"),
  caller: {
    kind: "agent",
    instance: grant.instance,
    scopes: new Set(grant.scopes),
    grantedAt: grant.approvedAt,
    ...(grant.apiOnly ? { apiOnly: true } : {}),
    ...(grant.remoteMcp ? { remoteMcp: true } : {}),
  },
});

export const hashMatches = (stored: Buffer, presented: Buffer): boolean =>
  stored.length === presented.length && timingSafeEqual(stored, presented);

export const loadFile = (path: string | undefined): AuthFile => {
  if (path === undefined || !existsSync(path)) return { enrollments: [], grants: [] };
  const schema = Schema.fromJsonString(StoredFile, {
    reviver: (key, value: unknown) =>
      (key === "scopes" || key === "requestedScopes") && Array.isArray(value)
        ? value.filter((scope) => scope !== "ingest")
        : value,
  });
  const file = Schema.decodeUnknownSync(schema)(readFileSync(path, "utf8"));
  const grants = file.grants.filter(({ instance }) => !BUILT_IN_INSTANCES.has(instance));
  return { grants, enrollments: file.enrollments.filter(isStoredEnrollment) };
};
