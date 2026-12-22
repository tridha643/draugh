import { Schema } from "effect";
import { AGENT_SCOPES } from "../../domain/permissions.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import { isEnrollment, isOAuthDelivery } from "../auth/enrollment.ts";

const tools = [
  {
    name: "request_access",
    description:
      "Request a named grant. Show only the approval link and code to the owner. The host keeps _meta.enrollmentId private.",
    inputSchema: {
      type: "object",
      required: ["name", "label", "host"],
      properties: {
        name: { type: "string" },
        label: { type: "string" },
        host: { type: "string", maxLength: 255 },
        requestedScopes: { type: "array", items: { enum: AGENT_SCOPES }, default: ["read"] },
      },
    },
  },
  {
    name: "claim_access",
    description: "Host only. Check for approval. Store _meta.token privately and use it as a bearer at /mcp.",
    inputSchema: {
      type: "object",
      required: ["enrollmentId"],
      properties: { enrollmentId: { type: "string" }, waitSeconds: { type: "integer", minimum: 0, maximum: 60 } },
    },
  },
];

const Rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.String,
  params: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
});
const validRpc = Schema.is(Rpc);
const Claim = Schema.is(
  Schema.Struct({
    enrollmentId: Schema.String.pipe(Schema.check(Schema.makeFilter((id) => !isOAuthDelivery(id)))),
    waitSeconds: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 60 })))),
  }),
);

const result = (data: Record<string, unknown>, secret?: { token: string } | { enrollmentId: string }) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: data,
  _meta: secret,
});

type EnrollmentHost = Pick<AuthHandlers, "enroll" | "pollEnrollment">;

const requestAccess = async (args: Record<string, unknown>, host: EnrollmentHost) => {
  const request = { ...args, requestedScopes: args["requestedScopes"] ?? ["read"] };
  if (!isEnrollment(request) || request.host.length > 255) return null;
  const scopes = AGENT_SCOPES.filter((s) => request.requestedScopes.includes(s));
  if (!scopes.includes("read") || scopes.length !== request.requestedScopes.length) return null;
  const { enrollmentId, ...ticket } = await host.enroll(request);
  return result(ticket, { enrollmentId });
};

const call = async (params: (typeof Rpc.Type)["params"], host: EnrollmentHost) => {
  const args = params?.arguments ?? {};
  if (params?.name === "request_access") return requestAccess(args, host);
  if (params?.name !== "claim_access" || !Claim(args)) return null;
  const reply = await host.pollEnrollment(args.enrollmentId, args.waitSeconds);
  if (reply.status !== "approved") return result(reply);
  const { token, ...approved } = reply;
  return result(approved, { token });
};

/** Separate from the Board MCP server so enrollment can never dispatch a workspace tool. */
export const enrollmentRpc = async (body: unknown, host: EnrollmentHost) => {
  const jsonrpc = "2.0";
  const rpc = validRpc(body) ? body : null;
  const id = rpc ? rpc.id : null;
  const error = (code: number, message: string) => ({ jsonrpc, id, error: { code, message } });
  if (!rpc) return error(-32600, "Invalid request");
  if (id === undefined) return null;
  switch (rpc.method) {
    case "initialize":
      return {
        jsonrpc,
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "draugh-enrollment", version: "1.0.0" },
        },
      };
    case "ping":
      return { jsonrpc, id, result: {} };
    case "tools/list":
      return { jsonrpc, id, result: { tools } };
    case "tools/call": {
      const reply = await call(rpc.params, host);
      return reply ? { jsonrpc, id, result: reply } : error(-32602, "Invalid enrollment tool or arguments");
    }
    default:
      return error(-32601, "Method not found");
  }
};
