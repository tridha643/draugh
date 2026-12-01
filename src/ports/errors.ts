import { Data } from "effect";
import {
  apiError,
  type ApiErrorCode,
  type ApiErrorEnvelope,
  type LintReport,
  type ValidationIssue,
} from "../domain/api.ts";
import type { BaseVersion } from "../domain/board.ts";

/** 400: schema validation failed or a required precondition header is missing. */
export class BadRequestError extends Data.TaggedError("BadRequestError")<{
  readonly message: string;
  readonly issues: ReadonlyArray<ValidationIssue>;
}> {}

/** 401: missing or invalid bearer token, or a non-tailnet source IP. */
export class UnauthorizedError extends Data.TaggedError("UnauthorizedError")<{ readonly message: string }> {}

/** 403: missing scope, or a human-only action (approve, revoke, resolve, palette, marks) from an agent. */
export class ForbiddenError extends Data.TaggedError("ForbiddenError")<{ readonly message: string }> {}

export class NotFoundError extends Data.TaggedError("NotFoundError")<{ readonly message: string }> {}

/** 409: stale `If-Match` baseVersion or an `Idempotency-Key` replayed with a different payload. */
export class ConflictError extends Data.TaggedError("ConflictError")<{
  readonly message: string;
  readonly currentBaseVersion: BaseVersion | null;
}> {}

/** 413: request exceeded `MAX_BODY_BYTES` or card content exceeded `MAX_CARD_BYTES`. */
export class PayloadTooLargeError extends Data.TaggedError("PayloadTooLargeError")<{ readonly message: string }> {}

/** 422: agent HTML failed silent `ds:validate`; the report goes to the agent only. */
export class DesignLintFailedError extends Data.TaggedError("DesignLintFailedError")<{
  readonly report: LintReport;
}> {
  override get message(): string {
    return `ds:validate found ${this.report.errorCount} design error(s); fix issues[] and retry`;
  }
}

/** 503: held-connection cap reached, capture pool busy, or X hydration offline. */
export class UnavailableError extends Data.TaggedError("UnavailableError")<{
  readonly message: string;
  readonly retryAfterSeconds: number;
}> {}

export class InternalError extends Data.TaggedError("InternalError")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

export type DeskError =
  | BadRequestError
  | UnauthorizedError
  | ForbiddenError
  | NotFoundError
  | ConflictError
  | PayloadTooLargeError
  | DesignLintFailedError
  | UnavailableError
  | InternalError;

const CODE_BY_TAG = {
  BadRequestError: "bad_request",
  UnauthorizedError: "unauthorized",
  ForbiddenError: "forbidden",
  NotFoundError: "not_found",
  ConflictError: "conflict",
  PayloadTooLargeError: "payload_too_large",
  DesignLintFailedError: "design_lint_failed",
  UnavailableError: "unavailable",
  InternalError: "internal",
} satisfies Record<DeskError["_tag"], ApiErrorCode>;

/** Wire envelope for any port error; internal causes never leak to the caller. */
export const toApiErrorEnvelope = (error: DeskError): ApiErrorEnvelope => {
  switch (error._tag) {
    case "BadRequestError":
      return apiError("bad_request", error.message, { issues: error.issues });
    case "ConflictError":
      return apiError("conflict", error.message, { currentBaseVersion: error.currentBaseVersion });
    case "DesignLintFailedError":
      return apiError("design_lint_failed", error.message, {
        issues: error.report.issues,
        nextSteps: error.report.nextSteps,
      });
    case "InternalError":
      return apiError("internal", "internal error");
    default:
      return apiError(CODE_BY_TAG[error._tag], error.message);
  }
};
