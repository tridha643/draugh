import { describe, expect, it } from "vitest";
import type { EnrollmentStatus } from "../../ports/auth.ts";
import { enrollmentRpc } from "./enrollment.ts";

const ticket = {
  enrollmentId: "private",
  userCode: "ABCD-1234",
  approveUrl: "https://draugh.test/login?code=ABCD-1234",
  expiresAt: "2026-01-01T00:10:00.000Z",
};
const makeHost = (status: EnrollmentStatus = { status: "pending" }) => {
  const enrolled: Array<unknown> = [];
  const polled: Array<unknown> = [];
  return {
    enrolled,
    polled,
    enroll: async (request: unknown) => (enrolled.push(request), ticket),
    pollEnrollment: async (...args: ReadonlyArray<unknown>) => (polled.push(args), status),
  };
};
const rpc = (method: string, params?: object, host = makeHost()) =>
  enrollmentRpc({ jsonrpc: "2.0", id: 7, method, ...(params && { params }) }, host);
const callTool = (name: string, args?: object, host = makeHost()) =>
  rpc("tools/call", { name, ...(args && { arguments: args }) }, host);
const failure = (code: number, message: string, id: number | null = 7) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
const reply = (structuredContent: object, _meta?: object) => ({
  jsonrpc: "2.0",
  id: 7,
  result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent, _meta },
});
const invalid = failure(-32602, "Invalid enrollment tool or arguments");

describe("adapters/mcp/enrollment", () => {
  it("speaks the MCP handshake and lists only the enrollment tools", async () => {
    expect(await rpc("initialize")).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "draugh-enrollment", version: "1.0.0" },
      },
    });
    expect(await rpc("ping")).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    const string = { type: "string" };
    expect(await rpc("tools/list")).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: {
        tools: [
          {
            name: "request_access",
            description: expect.stringContaining("The host keeps _meta.enrollmentId private."),
            inputSchema: {
              type: "object",
              required: ["name", "label", "host"],
              properties: {
                name: string,
                label: string,
                host: { ...string, maxLength: 255 },
                requestedScopes: { type: "array", items: { enum: ["read", "write", "edit"] }, default: ["read"] },
              },
            },
          },
          {
            name: "claim_access",
            description: expect.stringContaining("Store _meta.token privately"),
            inputSchema: {
              type: "object",
              required: ["enrollmentId"],
              properties: { enrollmentId: string, waitSeconds: { type: "integer", minimum: 0, maximum: 60 } },
            },
          },
        ],
      },
    });
    expect(await rpc("board_snapshot")).toEqual(failure(-32601, "Method not found"));
    expect(await enrollmentRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, makeHost())).toBeNull();
    for (const body of [null, {}, { jsonrpc: "1.0", id: 7, method: "ping" }])
      expect(await enrollmentRpc(body, makeHost())).toEqual(failure(-32600, "Invalid request", null));
  });

  it("keeps the claim key out of what the agent shows", async () => {
    const { enrollmentId, ...shown } = ticket;
    const host = makeHost();
    const args = { name: "codex", label: "vps", host: "h".repeat(255) };
    expect(await callTool("request_access", args, host)).toEqual(reply(shown, { enrollmentId }));
    await callTool("request_access", { ...args, requestedScopes: ["edit", "read"] }, host);
    for (const change of [
      { host: "h".repeat(256) },
      { name: "not valid" },
      { requestedScopes: ["write"] },
      { requestedScopes: ["read", "read"] },
      { requestedScopes: ["read", "webhooks"] },
    ])
      expect(await callTool("request_access", { ...args, ...change }, host)).toEqual(invalid);
    expect(host.enrolled).toEqual([
      { ...args, requestedScopes: ["read"] },
      { ...args, requestedScopes: ["edit", "read"] },
    ]);
  });

  it("hands over the token once approved and never collects an OAuth approval", async () => {
    const scopes = ["read"] as const;
    const instance = "codex@vps" as never;
    const approved = makeHost({ status: "approved", token: "tok", instance, scopes });
    expect(await callTool("claim_access", { enrollmentId: "private", waitSeconds: 60 }, approved)).toEqual(
      reply({ status: "approved", instance, scopes }, { token: "tok" }),
    );
    expect(approved.polled).toEqual([["private", 60]]);
    const host = makeHost();
    expect(await callTool("claim_access", { enrollmentId: "private", waitSeconds: 0 }, host)).toEqual(
      reply({ status: "pending" }),
    );
    for (const args of [
      { enrollmentId: "oauth:private" },
      { enrollmentId: "private", waitSeconds: 61 },
      { enrollmentId: "private", waitSeconds: -1 },
      { enrollmentId: "private", waitSeconds: 0.5 },
      undefined,
    ])
      expect(await callTool("claim_access", args, host)).toEqual(invalid);
    expect(await callTool("write_card", { enrollmentId: "private" }, host)).toEqual(invalid);
    expect(await rpc("tools/call")).toEqual(invalid);
    expect(host.polled).toEqual([["private", 0]]);
  });
});
