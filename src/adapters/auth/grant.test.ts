import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { InstanceId } from "../../domain/board-ids.ts";
import { createTicket } from "./enrollment.ts";
import { approvalTime, callerIdentity, directGrant, hasScope, reviewedGrant } from "./grant.ts";

const iid = Schema.decodeSync(InstanceId);
const owner = iid("owner@app");
const bot = iid("codex@bot");

describe("adapters/auth/grant", () => {
  it("resolves write-or-edit once the card is known", () => {
    const write = new Set(["write"]);
    const edit = new Set(["edit"]);
    const none = new Set(["read"]);
    expect([write, edit, none].map((s) => hasScope(s, "write-or-edit"))).toEqual([true, true, false]);
    expect([write, edit].map((s) => hasScope(s, "write-or-edit", null))).toEqual([true, false]);
    expect([write, edit].map((s) => hasScope(s, "write-or-edit", "v1"))).toEqual([false, true]);
    expect([none, write].map((s) => hasScope(s, "read"))).toEqual([true, false]);
  });

  it("lets a review narrow a request but never widen it", () => {
    const grant = (scopes: ReadonlyArray<"read" | "write" | "edit" | "webhooks">) =>
      reviewedGrant(bot, ["read", "write", "webhooks"], scopes, owner);
    expect(grant(["read"])).toStrictEqual({ instance: bot, scopes: ["read"], approvedBy: owner });
    expect(grant(["read", "write"])?.scopes).toEqual(["read", "write"]);
    expect(reviewedGrant(bot, ["read", "edit"], ["read", "edit"], owner)?.scopes).toEqual(["read", "edit"]);
    for (const scopes of [[], ["write"], ["read", "edit"], ["read", "webhooks"]] as const)
      expect(grant(scopes)).toBeNull();
    expect(reviewedGrant(bot, ["read"], "read" as never, owner)).toBeNull();
  });

  it("grants only against the version the owner saw", () => {
    const req = { instance: bot };
    expect(directGrant(req, owner, undefined)).toStrictEqual({ instance: bot, scopes: ["read"], approvedBy: owner });
    expect(directGrant({ ...req, apiOnly: true, write: true }, owner, undefined)).toStrictEqual({
      instance: bot,
      scopes: ["read", "write"],
      approvedBy: owner,
      apiOnly: true,
    });
    expect(directGrant({ ...req, remoteMcp: true, replace: "t1" }, owner, "t1")).toMatchObject({ remoteMcp: true });
    expect(directGrant(req, owner, "t1")).toBeNull();
    expect(directGrant({ ...req, replace: "t1" }, owner, "t2")).toBeNull();
    expect(directGrant({ instance: owner }, owner, undefined)).toBeNull();
    for (const name of ["public@web", "local@mcp", "local@cli", "local@loopback"])
      expect(directGrant({ instance: iid(name) }, owner, undefined)).toBeNull();
  });

  it("moves the approval time forward even within one tick", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    expect(approvalTime(now, undefined)).toBe("2026-01-01T00:00:00.000Z");
    expect(approvalTime(now, "2026-01-01T00:00:00.000Z")).toBe("2026-01-01T00:00:00.001Z");
    expect(approvalTime(now, "2025-01-01T00:00:00.000Z")).toBe("2026-01-01T00:00:00.000Z");
  });

  it("reports only the verified identity", () => {
    const scopes = new Set(["read"] as const);
    expect(callerIdentity({ instance: bot, kind: "agent", scopes, remoteMcp: true })).toStrictEqual({
      instance: bot,
      kind: "agent",
      scopes: ["read"],
    });
  });

  it("zero-pads generated enrollment user codes to four digits", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(createTicket("https://app.test", 0).userCode).toMatch(/^[A-HJ-NP-Z]{4}-\d{4}$/);
    }
  });
});
