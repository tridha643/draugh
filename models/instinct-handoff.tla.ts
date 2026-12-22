/**
 * Two token generations, a delayed or lost owner response, a stale Vault entry, and a
 * competing MCP enrollment for the same identity. Versions stand for distinct secrets.
 * A Vault save is a manual action. Network security and Vault internals are outside this model.
 */
import { directGrant, reviewedGrant, hasScope } from "../src/adapters/auth/grant.ts";
import { grantScopes } from "../src/domain/permissions.ts";
import type { InstanceId } from "../src/domain/board.ts";

type Version = 0 | 1 | 2;
const owner = "tri@desk" as InstanceId;
const phone = "instinct@phone" as InstanceId;
let latest: Version = 0;
let active: Version = 0;
let shown: Version = 0;
let vault: Version = 0;
let apiOnly = false;
let write = false;
let edit = false;
let pending = false;
let requestedWrite = false;
let requestedEdit = false;
let approved = false;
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
  pending = false;
  approved = false;
};

export const saveVault = () => {
  if (shown !== 0) vault = shown;
};

export const close = () => {
  shown = 0;
};

export const requestMcp = (create: boolean, revise: boolean) => {
  if (pending || approved || latest === 2) return;
  pending = true;
  requestedWrite = create;
  requestedEdit = revise;
};

export const review = (approve: boolean, create: boolean, revise: boolean) => {
  if (!pending) return;
  if (!approve) {
    pending = false;
    return;
  }
  const grant = reviewedGrant(phone, grantScopes(requestedWrite, requestedEdit), grantScopes(create, revise), owner);
  if (!grant) return;
  if ((create && !requestedWrite) || (revise && !requestedEdit)) leakedScope = true;
  requestedWrite = grant.scopes.includes("write");
  requestedEdit = grant.scopes.includes("edit");
  pending = false;
  approved = true;
};

/** The Vault token keeps working until the MCP client collects its replacement. */
export const claim = () => {
  if (!approved) return;
  latest = latest === 0 ? 1 : 2;
  active = latest;
  apiOnly = false;
  write = requestedWrite;
  edit = requestedEdit;
  approved = false;
};

export const abandon = () => {
  approved = false;
};

export const revoke = () => {
  if (!active) return;
  active = 0;
  approved = false;
  pending = false;
};

export const useVault = (mcp: boolean, existing: boolean) => {
  if (vault === 0 || vault !== active || (mcp && apiOnly)) return;
  const scopes = new Set(grantScopes(write, edit));
  const allowed = hasScope(scopes, "write-or-edit", existing ? "card" : null);
  if (mcp || !apiOnly || vault !== latest || allowed !== (existing ? edit : write)) unauthorized = true;
};

export const onlyCurrentVaultTokenWorks = () => !unauthorized && !staleIssued;
export const scopesMatchReview = () => !leakedScope;
export const approvalNeverOutlivesIssuance = () => !approved || latest !== 2;
