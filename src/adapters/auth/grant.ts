import type { Caller, IssueGrantRequest } from "../../domain/api.ts";
import type { InstanceId } from "../../domain/board-ids.ts";
import type { Scope } from "../../domain/board.ts";
import { AGENT_SCOPES, BUILT_IN_INSTANCES, cardScope, grantScopes } from "../../domain/permissions.ts";
import type { AgentGrant } from "../../ports/auth.ts";

export const REMOTE_SCOPES: ReadonlySet<string> = new Set(AGENT_SCOPES);

export const callerIdentity = ({ instance, kind, scopes }: Caller) => ({ instance, kind, scopes: [...scopes] });

export const hasScope = (scopes: ReadonlySet<string>, scope: string, current?: string | null) => {
  if (scope !== "write-or-edit") return scopes.has(scope);
  if (current !== undefined) return scopes.has(cardScope(current));
  return scopes.has("write") || scopes.has("edit");
};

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

// why: hashing is async, so compare inside the storage transaction or a newer grant gets overwritten.
export const directGrant = (
  req: IssueGrantRequest,
  approver: InstanceId,
  current: string | undefined,
): Omit<AgentGrant, "approvedAt"> | null => {
  if (current !== req.replace || req.instance === approver || BUILT_IN_INSTANCES.has(req.instance)) return null;
  return {
    instance: req.instance,
    scopes: grantScopes(req.write, req.edit),
    approvedBy: approver,
    ...(req.apiOnly ? { apiOnly: true } : {}),
    ...(req.remoteMcp ? { remoteMcp: true } : {}),
  };
};

export const approvalTime = (now: number, current: string | undefined) =>
  new Date(current ? Math.max(now, Date.parse(current) + 1) : now).toISOString();
