import type { AgentGrant, RunAction } from "./agentGrants";

export function ConnectedAgentsSection({
  loaded,
  grants,
  busy,
  run,
}: {
  loaded: boolean;
  grants: AgentGrant[];
  busy: boolean;
  run: RunAction;
}) {
  return (
    <>
      <h2>Agent access</h2>
      {loaded && !grants.length && <p>No connected agents.</p>}
      {grants.map((grant) => (
        <article key={grant.instance}>
          <header>
            <strong>{grant.instance}</strong>
            <button
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Revoke access for ${grant.instance}?`))
                  void run("revoke", { instance: grant.instance }, "Access revoked.");
              }}
            >
              Revoke
            </button>
          </header>
          <p>
            {grant.scopes.join(", ")}
            {grant.apiOnly ? " · HTTP API only" : grant.remoteMcp && " · Remote access"} · Approved by{" "}
            {grant.approvedBy}
          </p>
        </article>
      ))}
    </>
  );
}
