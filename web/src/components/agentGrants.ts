

export type AgentGrant = {
  apiOnly?: boolean;
  remoteMcp?: boolean;
  approvedAt: string;
  instance: string;
  scopes: string[];
  approvedBy: string;
};
export type PendingRequest = { instance: string; host: string; requestedScopes: string[]; userCode: string; expiresAt: string };

export type IssuedGrant = AgentGrant & { token: string };
export const readOnlyGrant = { write: false, edit: false };
export type GrantPermissions = typeof readOnlyGrant;
export type GrantRequest = GrantPermissions & { instance: string; remoteMcp: boolean; apiOnly?: boolean; replace?: string };

export const selectedScopes = (access: GrantPermissions) => [
  "read",
  ...(access.write ? ["write"] : []),
  ...(access.edit ? ["edit"] : []),
];

export type RunAction = (
  action: string,
  body: { instance?: string; userCode?: string; scopes?: string[] },
  success: string,
) => Promise<void>;

export const isValidIssuedGrant = (result: IssuedGrant, request: GrantRequest) =>
  Boolean(result.token) &&
  result.instance === request.instance &&
  Boolean(result.approvedAt) &&
  Boolean(result.apiOnly) === Boolean(request.apiOnly);
