import type { Caller, IssueGrantRequest } from "../../domain/api.ts";
import type { InstanceId, Scope } from "../../domain/board.ts";
import { AGENT_SCOPES, cardScope, grantScopes } from "../../domain/permissions.ts";
import type { AgentGrant } from "../../ports/auth.ts";

export const REMOTE_SCOPES: ReadonlySet<string> = new Set(AGENT_SCOPES);

/** The verified grant identifies the connector. Thread IDs and client metadata never select an identity. */
export const callerIdentity = ({ instance, kind, scopes }: Caller) => ({ instance, kind, scopes: [...scopes] });

/** PUT accepts either permission until the store knows whether the card exists. */
export const hasScope = (scopes: ReadonlySet<string>, scope: string, current?: string | null) => {
  if (scope !== "write-or-edit") return scopes.has(scope);
  if (current !== undefined) return scopes.has(cardScope(current));
  return scopes.has("write") || scopes.has("edit");
};

/** A review can narrow a request but never add access. */
export const reviewedGrant = (
  instance: InstanceId,
  requested: readonly Scope[],
  scopes: readonly Scope[],
  approver: InstanceId,
) => {
  if (!Array.isArray(scopes) || !scopes.includes("read")) return null;
  if (scopes.some((s) => !REMOTE_SCOPES.has(s) || !requested.includes(s))) return null;
  return directGrant({ instance, write: scopes.includes("write"), edit: scopes.includes("edit") }, approver, undefined);
};

/** Compare against the current grant inside the storage transaction, after any async hashing. */
export const directGrant = (
  req: IssueGrantRequest,
  approver: InstanceId,
  current: string | undefined,
): Omit<AgentGrant, "approvedAt"> | null => {
  if (current !== req.replace || req.instance === approver || req.instance === "public@web") return null;
  return {
    instance: req.instance,
    scopes: grantScopes(req.write, req.edit),
    approvedBy: approver,
    ...(req.apiOnly ? { apiOnly: true } : {}),
    ...(req.remoteMcp ? { remoteMcp: true } : {}),
  };
};

/** approvedAt is also the version checked by a replacement, even for two approvals in one tick. */
export const approvalTime = (now: number, current: string | undefined) =>
  new Date(current ? Math.max(now, Date.parse(current) + 1) : now).toISOString();
