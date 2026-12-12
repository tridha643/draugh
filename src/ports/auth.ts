import { Context, type Effect } from "effect";
import type { ApproveRequest, Caller, EnrollRequest, RevokeRequest } from "../domain/api.ts";
import type { InstanceId, Scope } from "../domain/board.ts";
import type { ConflictError, NotFoundError, UnavailableError } from "./errors.ts";

export interface EnrollmentTicket {
  readonly enrollmentId: string;
  readonly userCode: string;
  readonly approveUrl: string;
  readonly expiresAt: string;
}

export type EnrollmentStatus =
  | { readonly status: "pending" | "expired" | "claimed" }
  | {
      readonly status: "approved";
      readonly token: string;
      readonly instance: InstanceId;
      readonly scopes: ReadonlyArray<Scope>;
    };

export interface AgentGrant {
  readonly instance: InstanceId;
  readonly scopes: ReadonlyArray<Scope>;
  readonly approvedBy: InstanceId;
  readonly approvedAt: string;
}

/** Device-code enrollment, Tailscale WhoIs humans, and `timingSafeEqual` scoped bearer tokens. */
export interface AuthStoreShape {
  readonly enroll: (req: EnrollRequest) => Effect.Effect<EnrollmentTicket, ConflictError | UnavailableError>;
  /** Returns the bearer token exactly once; later polls report `claimed`. */
  readonly pollEnrollment: (enrollmentId: string) => Effect.Effect<EnrollmentStatus, NotFoundError>;
  readonly approve: (
    userCode: string,
    scopes: ReadonlyArray<Scope>,
    approver: InstanceId,
  ) => Effect.Effect<AgentGrant, NotFoundError>;
  readonly revoke: (instance: InstanceId) => Effect.Effect<boolean>;
  readonly listGrants: () => Effect.Effect<ReadonlyArray<AgentGrant>>;
  readonly verifyBearer: (token: string) => Effect.Effect<Caller | null>;
  /** Resolves a tailnet source IP to a human caller via `tailscale whois`. */
  readonly whois: (ip: string, proxyLogin?: string | null) => Effect.Effect<Caller | null>;
}

export class AuthStore extends Context.Service<AuthStore, AuthStoreShape>()("draugh/ports/auth/AuthStore") {}

/** Promise-facing `/auth/*` handlers: device-code enrollment, human approve/revoke, and caller resolution. */
export interface AuthHandlers {
  readonly enroll: (req: EnrollRequest) => Promise<EnrollmentTicket>;
  /** Resolves once approved, expired, or claimed, or after `waitSeconds`; returns the token exactly once. */
  readonly pollEnrollment: (
    enrollmentId: string,
    waitSeconds?: number,
    signal?: AbortSignal,
  ) => Promise<EnrollmentStatus>;
  readonly approve: (req: typeof ApproveRequest.Type, caller: Caller) => Promise<AgentGrant>;
  readonly revoke: (req: typeof RevokeRequest.Type, caller: Caller) => Promise<{ readonly revoked: boolean }>;
  readonly listGrants: (caller: Caller) => Promise<ReadonlyArray<AgentGrant>>;
  readonly verifyBearer: (token: string) => Promise<Caller | null>;
  /** Tailscale WhoIs for a source IP; null when the IP is not a known human. */
  readonly whois: (ip: string, proxyLogin?: string | null) => Promise<Caller | null>;
}
