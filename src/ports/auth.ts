import { Context, type Effect } from "effect";
import type { Caller, EnrollRequest } from "../domain/api.ts";
import type { InstanceId, Scope } from "../domain/board.ts";
import type { ConflictError, NotFoundError } from "./errors.ts";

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
  readonly enroll: (req: EnrollRequest) => Effect.Effect<EnrollmentTicket, ConflictError>;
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
  readonly whois: (ip: string) => Effect.Effect<Caller | null>;
}

export class AuthStore extends Context.Service<AuthStore, AuthStoreShape>()("desk/ports/auth/AuthStore") {}
