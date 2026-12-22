/**
 * Models the shared grant policy and the two stores. A tab can hold a stale version while a different
 * tab issues, revokes or approves a device. Two distinct token generations per identity cover creation,
 * replacement and recreation. A token number represents the secret and its version, never its value.
 * One request at a time stands for a device code or an OAuth approval. Approving it only permits a collection.
 * The client may never collect it, or may collect it after another tab changed the grant.
 * The server checks each request independently. HTTPS, hashing and storage internals are outside this model.
 */
import { callerIdentity, directGrant, hasScope, reviewedGrant } from "../src/adapters/auth/grant.ts";
import { grantScopes } from "../src/domain/permissions.ts";
import type { InstanceId } from "../src/domain/board.ts";

type Agent = "grok@review" | "grok@author";
type Version = 0 | 1 | 2;
type Grant = { version: Version; write: boolean; edit: boolean; remote: boolean };
const absent: Grant = { version: 0, write: false, edit: false, remote: false };
const owner = "tri@desk" as InstanceId;
let grants: Record<Agent, Grant> = { "grok@review": absent, "grok@author": absent };
let issued: Record<Agent, Version> = { "grok@review": 0, "grok@author": 0 };
let rejectedWrongly = false;
let bypass = false;
let leakedScope = false;
let staleAccepted = false;
let wrongIdentity = false;
let ticket: "pending" | "approved" | "claimed" | "denied" | "expired" = "pending";
// The grant the owner saw when approving, and who holds the token for each grant.
let seen: Version = 0;
let held: Record<Agent, Version> = { "grok@review": 0, "grok@author": 0 };
let deliveries = 0;

const version = (n: Version) => (n === 0 ? undefined : n === 1 ? "one" : "two");

// Any grant change for an identity closes its open request.
const retire = (id: Agent) => {
  if (id === "grok@review" && (ticket === "pending" || ticket === "approved")) ticket = "denied";
};

const save = (id: Agent, write: boolean, edit: boolean, remote: boolean) => {
  const next = issued[id] === 0 ? 1 : 2;
  retire(id);
  issued[id] = next;
  grants[id] = { version: next, write, edit, remote };
};

/** Each reviewed version represents a request that may have waited for the transaction. */
export const issue = (id: Agent, reviewed: Version, write: boolean, edit: boolean, remote: boolean) => {
  if (issued[id] === 2 || reviewed > issued[id]) return;
  const before = grants[id].version;
  const details = directGrant(
    { instance: id as InstanceId, write, edit, remoteMcp: remote, replace: version(reviewed) },
    owner,
    version(before),
  );
  if (!details) {
    rejectedWrongly = reviewed === before;
    return;
  }
  if (before !== reviewed) staleAccepted = true;
  const canWrite = details.scopes.includes("write");
  const canEdit = details.scopes.includes("edit");
  const canConnect = details.remoteMcp === true;
  const scopes = new Set(details.scopes);
  if (
    hasScope(scopes, "write-or-edit") !== (write || edit) ||
    hasScope(scopes, "write-or-edit", null) !== write ||
    hasScope(scopes, "write-or-edit", "existing") !== edit
  )
    leakedScope = true;
  if (
    canWrite !== write ||
    canEdit !== edit ||
    canConnect !== remote ||
    details.instance !== id ||
    !details.scopes.includes("read")
  )
    leakedScope = true;
  save(id, canWrite, canEdit, canConnect);
  held[id] = issued[id];
};

export const attemptReserved = (id: "tri@desk" | "public@web") => {
  bypass = directGrant({ instance: id as InstanceId, write: true }, owner, undefined) !== null;
};

const approved = () => {
  ticket = "approved";
  seen = grants["grok@review"].version;
};

export const request = () => {
  if (ticket === "pending" || ticket === "approved") return;
  ticket = "pending";
  deliveries = 0;
};

export const approveDevice = () => {
  if (ticket !== "pending" || !reviewedGrant("grok@review" as InstanceId, ["read"], ["read"], owner)) return;
  approved();
};

/** OAuth skips the pending queue. A tab that missed a change cannot replace the newer grant. */
export const approveOAuth = (reviewed: Version) => {
  if (reviewed > issued["grok@review"]) return;
  const before = grants["grok@review"].version;
  const req = { instance: "grok@review" as InstanceId, remoteMcp: true, replace: version(reviewed) };
  if (!directGrant(req, owner, version(before))) return;
  if (before !== reviewed) staleAccepted = true;
  retire("grok@review");
  deliveries = 0;
  approved();
};

export const denyDevice = () => {
  if (ticket === "pending") ticket = "denied";
};

export const expire = () => {
  if (ticket === "pending" || ticket === "approved") ticket = "expired";
};

export const poll = () => {
  if (ticket !== "approved" || issued["grok@review"] === 2) return;
  if (grants["grok@review"].version !== seen) staleAccepted = true;
  save("grok@review", false, false, false);
  held["grok@review"] = issued["grok@review"];
  ticket = "claimed";
  deliveries += 1;
};

export const revoke = (id: Agent) => {
  grants[id] = absent;
  retire(id);
};

// Trace metadata can name another bot. The authenticated grant is authoritative.
export const identify = (id: Agent, reported: Agent) => {
  const grant = grants[id];
  if (grant.version === 0) return;
  const caller = {
    instance: id as InstanceId,
    kind: "agent" as const,
    scopes: new Set(grantScopes(grant.write, grant.edit)),
    _meta: { instance: reported },
  };
  const result = callerIdentity(caller);
  if (
    result.instance !== id ||
    result.scopes.includes("write") !== grant.write ||
    result.scopes.includes("edit") !== grant.edit ||
    "_meta" in result
  )
    wrongIdentity = true;
};

export const onlyAuthenticatedIdentity = () => !wrongIdentity;
export const onlyReviewedGrantsChange = () => !staleAccepted && !rejectedWrongly && !bypass;
export const permissionsMatch = () => !leakedScope;
export const onlyCurrentTokensWork = () =>
  (grants["grok@review"].version === 0 || grants["grok@review"].version === issued["grok@review"]) &&
  (grants["grok@author"].version === 0 || grants["grok@author"].version === issued["grok@author"]);
export const approvalIsCollectedOnce = () => deliveries <= 1 && (ticket !== "approved" || deliveries === 0);
/** An abandoned approval leaves nothing to revoke, and never blocks its name. */
export const everyGrantHasAHolder = () =>
  (grants["grok@review"].version === 0 || grants["grok@review"].version === held["grok@review"]) &&
  (grants["grok@author"].version === 0 || grants["grok@author"].version === held["grok@author"]);
export const approvalMatchesTheGrantSeen = () => ticket !== "approved" || grants["grok@review"].version === seen;
