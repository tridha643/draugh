import { describe, expect, it } from "vitest";
import { httpStatusForError } from "../domain/api.ts";
import { baseVersionOf } from "../domain/board-ids.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PayloadTooLargeError,
  UnauthorizedError,
  UnavailableError,
  isDeskError,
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
      [new UnavailableError({ message: "busy", retryAfterSeconds: 5 }), "unavailable", 503],
      [new InternalError({ message: "disk", cause: new Error("EIO") }), "internal", 500],
    ] as const;
    for (const [error, code, status] of cases) {
      const envelope = toApiErrorEnvelope(error);
      expect(envelope.error.code).toBe(code);
      expect(httpStatusForError(envelope.error.code)).toBe(status);
    }
  });

  it("carries recovery details: issues and the current baseVersion", () => {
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

describe("ports/errors isDeskError", () => {
  it("recognizes tagged port errors only", () => {
    expect(isDeskError(new NotFoundError({ message: "x" }))).toBe(true);
    expect(isDeskError(new ConflictError({ message: "x", currentBaseVersion: null }))).toBe(true);
    expect(isDeskError(new Error("x"))).toBe(false);
    expect(isDeskError({ _tag: "SomethingElse" })).toBe(false);
    expect(isDeskError(null)).toBe(false);
  });
});
