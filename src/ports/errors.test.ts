import { describe, expect, it } from "vitest";
import { httpStatusForError } from "../domain/api.ts";
import { baseVersionOf } from "../domain/board.ts";
import {
  BadRequestError,
  ConflictError,
  DesignLintFailedError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PayloadTooLargeError,
  UnauthorizedError,
  UnavailableError,
  toApiErrorEnvelope,
} from "./errors.ts";

describe("ports/errors", () => {
  it("maps every tagged error onto its wire code and status", () => {
    const cases = [
      [new BadRequestError({ message: "bad", issues: [] }), "bad_request", 400],
      [new UnauthorizedError({ message: "who?" }), "unauthorized", 401],
      [new ForbiddenError({ message: "human only" }), "forbidden", 403],
      [new NotFoundError({ message: "gone" }), "not_found", 404],
      [new ConflictError({ message: "stale", currentBaseVersion: null }), "conflict", 409],
      [new PayloadTooLargeError({ message: "too big" }), "payload_too_large", 413],
      [
        new DesignLintFailedError({
          report: { ruleset: "r", errorCount: 0, warnCount: 0, issues: [], nextSteps: [] },
        }),
        "design_lint_failed",
        422,
      ],
      [new UnavailableError({ message: "busy", retryAfterSeconds: 5 }), "unavailable", 503],
      [new InternalError({ message: "disk", cause: new Error("EIO") }), "internal", 500],
    ] as const;
    for (const [error, code, status] of cases) {
      const envelope = toApiErrorEnvelope(error);
      expect(envelope.error.code).toBe(code);
      expect(httpStatusForError(envelope.error.code)).toBe(status);
    }
  });

  it("carries recovery details: issues, nextSteps, and the current baseVersion", () => {
    const issues = [{ path: "kind", message: "Expected html" }];
    expect(toApiErrorEnvelope(new BadRequestError({ message: "invalid body", issues }))).toEqual({
      error: { code: "bad_request", message: "invalid body", issues },
    });

    const current = baseVersionOf("v2");
    expect(
      toApiErrorEnvelope(new ConflictError({ message: "stale baseVersion", currentBaseVersion: current })),
    ).toEqual({
      error: { code: "conflict", message: "stale baseVersion", currentBaseVersion: current },
    });

    const report = {
      ruleset: "tri-site",
      errorCount: 1,
      warnCount: 0,
      issues: [
        { rule: "no-raw-color", severity: "error", line: 3, token: "#fff", message: "Raw hex", fix: "Use tokens" },
      ] as const,
      nextSteps: ["Use tokens"],
    };
    const lint = new DesignLintFailedError({ report });
    expect(lint.message).toBe("ds:validate found 1 design error(s); fix issues[] and retry");
    expect(toApiErrorEnvelope(lint)).toEqual({
      error: { code: "design_lint_failed", message: lint.message, issues: report.issues, nextSteps: ["Use tokens"] },
    });

    expect(toApiErrorEnvelope(new UnavailableError({ message: "pool busy", retryAfterSeconds: 5 }))).toEqual({
      error: { code: "unavailable", message: "pool busy" },
    });
  });

  it("never leaks internal causes", () => {
    const envelope = toApiErrorEnvelope(new InternalError({ message: "git index.lock at /srv", cause: "x" }));
    expect(envelope).toEqual({ error: { code: "internal", message: "internal error" } });
  });

  it("keeps tags and messages for logging", () => {
    const error = new ForbiddenError({ message: "only humans resolve marks" });
    expect(error._tag).toBe("ForbiddenError");
    expect(error.message).toBe("only humans resolve marks");
  });
});
