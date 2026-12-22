/** The permissions available to named agents. Specialized service scopes never cross the remote listener. */
export const AGENT_SCOPES = ["read", "write", "edit"] as const;
type AgentScope = (typeof AGENT_SCOPES)[number];

export const grantScopes = (write = false, edit = false): AgentScope[] =>
  AGENT_SCOPES.filter((scope) => scope === "read" || (scope === "write" ? write : edit));

/** A null version is create-only. Stores must check that precondition inside the commit. */
export const cardScope = (baseVersion: string | null) => (baseVersion === null ? "write" : "edit");
