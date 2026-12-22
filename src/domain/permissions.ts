export const AGENT_SCOPES = ["read", "write", "edit"] as const;
type AgentScope = (typeof AGENT_SCOPES)[number];

export const grantScopes = (write = false, edit = false): AgentScope[] =>
  AGENT_SCOPES.filter((scope) => scope === "read" || (scope === "write" ? write : edit));

export const cardScope = (baseVersion: string | null) => (baseVersion === null ? "write" : "edit");
