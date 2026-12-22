import { useState } from "react";
import { AgentPermissions } from "./AgentPermissions";
import { type PendingRequest, type AgentGrant, type RunAction, readOnlyGrant } from "./agentGrants";

export function PendingSection({
  visible,
  grants,
  code,
  busy,
  message,
  onRefresh,
  run,
}: {
  visible?: PendingRequest[];
  grants: AgentGrant[];
  code?: string;
  busy: boolean;
  message: string;
  onRefresh: () => void;
  run: RunAction;
}) {
  return (
    <>
      {code === undefined && (
        <header>
          <h2>Pending requests</h2>
          <button disabled={busy} onClick={onRefresh}>
            Refresh
          </button>
        </header>
      )}
      {!visible && !message && <p>Loading…</p>}
      {visible?.length === 0 && !message && (
        <p>{code === undefined ? "No pending requests." : "This code is invalid, expired or already used."}</p>
      )}
      {visible?.map((item) => (
        <ReviewRequest
          key={item.userCode}
          item={item}
          busy={busy}
          existing={grants.some((grant) => grant.instance === item.instance)}
          approve={(scopes) =>
            void run("approve", { userCode: item.userCode, scopes }, "Approved. The agent appears here once it connects.")
          }
          deny={() => void run("deny", { userCode: item.userCode }, "Request denied.")}
        />
      ))}
    </>
  );
}

function ReviewRequest({
  item,
  busy,
  existing,
  approve,
  deny,
}: {
  item: PendingRequest;
  busy: boolean;
  existing: boolean;
  approve: (scopes: string[]) => void;
  deny: () => void;
}) {
  const [permissions, setPermissions] = useState(readOnlyGrant);
  return (
    <article>
      <strong>{item.instance}</strong>
      <p>Reported host · {item.host}</p>
      <p>Requested access · {item.requestedScopes.join(", ")}</p>
      {existing && <p>Approving replaces this agent’s existing token once it connects.</p>}
      <code>{item.userCode}</code>
      <p>
        Only approve if you started this request and the code matches the one your agent showed you. Expires at{" "}
        {new Date(item.expiresAt).toLocaleTimeString()}.
      </p>
      <AgentPermissions value={permissions} onChange={setPermissions} busy={busy} requested={item.requestedScopes} />
      <div className="account-actions">
        <button
          disabled={busy}
          className="account-primary"
          onClick={() =>
            approve(["read", ...(permissions.write ? ["write"] : []), ...(permissions.edit ? ["edit"] : [])])
          }
        >
          Approve
        </button>
        <button disabled={busy} onClick={deny}>
          Deny
        </button>
      </div>
    </article>
  );
}
