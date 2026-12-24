// why: versions stand for distinct secrets, and a Vault save is a manual action. Not checked: network security and Vault internals.
import { directGrant, reviewedGrant, hasScope } from "../src/adapters/auth/grant.ts";
import { grantScopes } from "../src/domain/permissions.ts";
import type { InstanceId } from "../src/domain/board.ts";

type Version = 0 | 1 | 2;
interface Scopes {
  write: boolean;
  edit: boolean;
}
const owner = "tri@desk" as InstanceId;
const phone = "instinct@phone" as InstanceId;
let latest: Version = 0;
let active: Version = 0;
let shown: Version = 0;
let vault: Version = 0;
let apiOnly = false;
let write = false;
let edit = false;
let pending: Scopes | null = null;
let approved: Scopes | null = null;
let revokedSinceApproval = false;
let leakedScope = false;
let staleIssued = false;
let unauthorized = false;

const version = (n: Version) => (n === 0 ? undefined : n === 1 ? "first" : "second");

export const issue = (reviewed: Version, create: boolean, revise: boolean, received: boolean) => {
  if (latest === 2 || reviewed > latest) return;
  const grant = directGrant(
    { instance: phone, replace: version(reviewed), apiOnly: true, write: create, edit: revise },
    owner,
    version(active),
  );
  if (!grant) return;
  if (reviewed !== active) staleIssued = true;
  latest = latest === 0 ? 1 : 2;
  active = latest;
  apiOnly = grant.apiOnly === true;
  write = grant.scopes.includes("write");
  edit = grant.scopes.includes("edit");
  if (write !== create || edit !== revise || !apiOnly) leakedScope = true;
  shown = received ? latest : 0;
  pending = null;
  approved = null;
};

export const saveVault = () => {
  if (shown !== 0) vault = shown;
};

export const close = () => {
  shown = 0;
};

export const requestMcp = (create: boolean, revise: boolean) => {
  if (pending !== null || latest === 2) return;
  pending = { write: create, edit: revise };
};

export const review = (approve: boolean, create: boolean, revise: boolean) => {
  if (pending === null) return;
  if (!approve) {
    pending = null;
    return;
  }
  const grant = reviewedGrant(phone, grantScopes(pending.write, pending.edit), grantScopes(create, revise), owner);
  if (!grant) return;
  if ((create && !pending.write) || (revise && !pending.edit)) leakedScope = true;
  approved = { write: grant.scopes.includes("write"), edit: grant.scopes.includes("edit") };
  pending = null;
  revokedSinceApproval = false;
};

export const claim = () => {
  if (approved === null) return;
  if (revokedSinceApproval) staleIssued = true;
  latest = latest === 0 ? 1 : 2;
  active = latest;
  apiOnly = false;
  write = approved.write;
  edit = approved.edit;
  pending = null;
  approved = null;
};

export const abandon = () => {
  approved = null;
};

export const revoke = () => {
  revokedSinceApproval = approved !== null;
  active = 0;
  approved = null;
  pending = null;
};

export const useVault = (mcp: boolean, existing: boolean) => {
  if (vault === 0 || vault !== active || (mcp && apiOnly)) return;
  const scopes = new Set(grantScopes(write, edit));
  const allowed = hasScope(scopes, "write-or-edit", existing ? "card" : null);
  if (mcp || !apiOnly || vault !== latest || allowed !== (existing ? edit : write)) unauthorized = true;
};

export const onlyCurrentVaultTokenWorks = () => !unauthorized && !staleIssued;
export const scopesMatchReview = () => !leakedScope;
export const approvalNeverOutlivesIssuance = () => approved === null || latest !== 2;
