export const AGENT_SCOPES = ["read", "write", "edit"] as const;
type AgentScope = (typeof AGENT_SCOPES)[number];

export const grantScopes = (write = false, edit = false): AgentScope[] =>
  AGENT_SCOPES.filter((scope) => scope === "read" || (scope === "write" ? write : edit));

export const cardScope = (baseVersion: string | null) => (baseVersion === null ? "write" : "edit");

// why: a token with the name of a built-in caller could release what that caller reserved.
export const BUILT_IN_INSTANCES: ReadonlySet<string | undefined> = new Set([
  "local@cli",
  "local@loopback",
  "local@mcp",
  "public@web",
]);
