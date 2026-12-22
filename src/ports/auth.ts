import { Context, type Effect } from "effect";
import type { ApproveRequest, Caller, EnrollRequest, IssueGrantRequest, RevokeRequest } from "../domain/api.ts";
import type { InstanceId, Scope } from "../domain/board.ts";
import type { BadRequestError, ConflictError, NotFoundError, UnavailableError } from "./errors.ts";

export interface EnrollmentTicket {
  readonly enrollmentId: string;
  readonly userCode: string;
  readonly approveUrl: string;
  readonly expiresAt: string;
}

export type EnrollmentStatus =
  | { readonly status: "pending" | "expired" | "claimed" | "denied" }
  | {
      readonly status: "approved";
      readonly token: string;
      readonly instance: InstanceId;
      readonly scopes: ReadonlyArray<Scope>;
    };

interface PendingRequest {
  readonly instance: InstanceId;
  readonly userCode: string;
  readonly host: string;
  readonly requestedScopes: ReadonlyArray<Scope>;
  readonly expiresAt: string;
}

export interface AgentGrant {
  readonly apiOnly?: boolean;
  readonly remoteMcp?: boolean;
  readonly instance: InstanceId;
  readonly scopes: ReadonlyArray<Scope>;
  readonly approvedBy: InstanceId;
  readonly approvedAt: string;
}

export type Approval = Pick<AgentGrant, "instance" | "scopes" | "approvedBy">;

/** Device-code enrollment, Tailscale WhoIs humans, and `timingSafeEqual` scoped bearer tokens. */
export interface AuthStoreShape {
  readonly pending: () => Effect.Effect<ReadonlyArray<PendingRequest>>;
  readonly deny: (code: string) => Effect.Effect<boolean>;
  readonly enroll: (req: EnrollRequest) => Effect.Effect<EnrollmentTicket, ConflictError | UnavailableError>;
  /** Creates the grant and returns its bearer token exactly once; later polls report `claimed`. */
  readonly pollEnrollment: (enrollmentId: string) => Effect.Effect<EnrollmentStatus, NotFoundError>;
  /** Permits one collection. Any current grant keeps working until then. */
  readonly approve: (
    userCode: string,
    scopes: ReadonlyArray<Scope>,
    approver: InstanceId,
  ) => Effect.Effect<Approval, BadRequestError | NotFoundError>;
  /** Records an approved OAuth delivery in one step. `replace` must name the current grant, if any. */
  readonly approveOAuth: (
    deliveryId: string,
    req: IssueGrantRequest,
    approver: InstanceId,
  ) => Effect.Effect<void, ConflictError>;
  readonly issue: (
    req: IssueGrantRequest,
    approver: InstanceId,
  ) => Effect.Effect<AgentGrant & { token: string }, ConflictError>;
  readonly revoke: (instance: InstanceId) => Effect.Effect<boolean>;
  readonly listGrants: () => Effect.Effect<ReadonlyArray<AgentGrant>>;
  readonly verifyBearer: (token: string, oauthMcp?: boolean) => Effect.Effect<Caller | null>;
  /** Resolves a tailnet source IP to a human caller via `tailscale whois`. */
  readonly whois: (ip: string, proxyLogin?: string | null, viaServeSocket?: boolean) => Effect.Effect<Caller | null>;
}

export class AuthStore extends Context.Service<AuthStore, AuthStoreShape>()("draugh/ports/auth/AuthStore") {}

/** Promise-facing `/auth/*` handlers: device-code enrollment, human approve/revoke, and caller resolution. */
export interface AuthHandlers {
  readonly pending: () => Promise<ReadonlyArray<PendingRequest>>;
  readonly deny: (code: string) => Promise<boolean>;
  readonly enroll: (req: EnrollRequest) => Promise<EnrollmentTicket>;
  /** Resolves once approved, expired, or claimed, or after `waitSeconds`; returns the token exactly once. */
  readonly pollEnrollment: (
    enrollmentId: string,
    waitSeconds?: number,
    signal?: AbortSignal,
  ) => Promise<EnrollmentStatus>;
  readonly approve: (req: typeof ApproveRequest.Type, caller: Caller) => Promise<Approval>;
  readonly approveOAuth: (deliveryId: string, req: IssueGrantRequest, approver: InstanceId) => Promise<void>;
  readonly issue: (req: IssueGrantRequest, approver: InstanceId) => Promise<AgentGrant & { token: string }>;
  readonly revoke: (req: typeof RevokeRequest.Type, caller: Caller) => Promise<{ readonly revoked: boolean }>;
  readonly listGrants: (caller: Caller) => Promise<ReadonlyArray<AgentGrant>>;
  readonly verifyBearer: (token: string, oauthMcp?: boolean) => Promise<Caller | null>;
  /** Tailscale WhoIs for a source IP; null when the IP is not a known human. */
  readonly whois: (ip: string, proxyLogin?: string | null, viaServeSocket?: boolean) => Promise<Caller | null>;
}
