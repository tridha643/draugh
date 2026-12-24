import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiBase } from "../host";
import { authRequest, type Identity } from "./accountApi";
import { AgentTokens } from "./AgentTokens";
import { CopyItem } from "./CopyItem";
import { ConnectedAgentsSection } from "./ConnectedAgents";
import { PendingSection } from "./PendingRequests";
import { type PendingRequest, type AgentGrant, type GrantRequest, type IssuedGrant, type RunAction, isValidIssuedGrant } from "./agentGrants";

const providers: Record<string, string> = { tailscale: "Tailscale", cloudflare: "Cloudflare Workers" };

function HostIntegrationDetails({ provider }: { provider: string }) {
  return (
    <details>
      <summary>Host integration · request_access</summary>
      <p>For a host with its own Draugh enrollment client. Point it at</p>
      <CopyItem text={`${location.origin}${apiBase()}/mcp/enroll`} label="enrollment URL" />
      {provider === "cloudflare" && <p>Enable CF_ALLOW_ENROLLMENT on the Worker during enrollment.</p>}
      <p>
        Call request_access. Check the code below and choose permissions. The client calls claim_access once approved,
        saves the bearer token privately and connects to /mcp.
      </p>
      <p>Other MCP clients can use OAuth or a named token.</p>
    </details>
  );
}

function AccountFooter({
  code,
  provider,
  busy,
  onLogout,
}: {
  code?: string;
  provider: string;
  busy: boolean;
  onLogout: () => void;
}) {
  if (code !== undefined) {
    return (
      <div className="account-actions">
        <a href={`${apiBase()}/`}>Open Board</a>
        <a href={`${apiBase()}/login`}>Account</a>
      </div>
    );
  }
  if (provider === "cloudflare") {
    return (
      <button disabled={busy} onClick={onLogout}>
        Sign out
      </button>
    );
  }
  if (provider === "exe.dev") {
    return (
      <form method="post" action="/__exe.dev/logout">
        <button>Sign out of exe.dev</button>
      </form>
    );
  }
  if (provider === "tailscale") {
    return <button onClick={() => location.reload()}>Reconnect with Tailscale</button>;
  }
  return null;
}

function HumanManagement({
  user,
  fullView,
  requests,
  grants,
  code,
  busy,
  message,
  issue,
  onRefresh,
  run,
}: {
  user: Identity;
  fullView: boolean;
  requests?: PendingRequest[];
  grants: AgentGrant[];
  code?: string;
  busy: boolean;
  message: string;
  issue: (request: GrantRequest) => Promise<IssuedGrant | undefined>;
  onRefresh: () => void;
  run: RunAction;
}) {
  const visible = requests?.filter((item) => code === undefined || item.userCode === code.toUpperCase());
  return (
    <>
      {fullView && requests && <AgentTokens user={user} grants={grants} busy={busy} issue={issue} />}
      {fullView && <HostIntegrationDetails provider={user.provider} />}
      <PendingSection
        visible={visible}
        grants={grants}
        code={code}
        busy={busy}
        message={message}
        onRefresh={onRefresh}
        run={run}
      />
      {fullView && <ConnectedAgentsSection loaded={Boolean(requests)} grants={grants} busy={busy} run={run} />}
    </>
  );
}

export function AccountPanel({ user, code, onClose, theme }: { user: Identity; code?: string; onClose?: () => void; theme?: ReactNode }) {
  const [requests, setRequests] = useState<PendingRequest[]>();
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const human = user.kind === "human";
  const refresh = useCallback(async () => {
    const [pending, connected] = await Promise.all([authRequest("pending"), authRequest("grants")]);
    setRequests(pending.pending);
    setGrants(connected.grants);
  }, []);
  useEffect(() => {
    if (human) void refresh().catch(() => setMessage("Couldn’t load agents. Please refresh."));
  }, [refresh, human]);
  const manage = async <T,>(operation: () => Promise<T>) => {
    setBusy(true);
    setMessage("");
    try {
      return await operation();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Refresh and try again.");
    } finally {
      setBusy(false);
    }
  };
  const issue = (request: GrantRequest) =>
    manage(async () => {
      const result: IssuedGrant = await authRequest("grants", request);
      if (!isValidIssuedGrant(result, request)) throw new Error("Refresh and check the grant before retrying.");
      const { token: _token, ...grant } = result;
      setGrants((all) => [grant, ...all.filter((g) => g.instance !== grant.instance)]);
      setRequests((all) => all?.filter((item) => item.instance !== grant.instance));
      return result;
    });
  const run: RunAction = async (action, body, success) => {
    await manage(async () => {
      const result = await authRequest(action, body);
      if (action === "logout") return location.replace(`${apiBase()}/`);
      if (action === "revoke") setGrants((all) => all.filter((g) => g.instance !== body.instance));
      setMessage(result.denied === false ? "This request is no longer pending." : success);
      await refresh();
    });
  };
  const fullView = code === undefined;
  return (
    <section className="account-panel">
      <header>
        <h1>{fullView ? "Account" : "Connect an agent"}</h1>
        {onClose && <button onClick={onClose}>Close</button>}
      </header>
      <p>
        Signed in as <strong>{user.instance}</strong> via {providers[user.provider] ?? user.provider}
      </p>
      {theme}
      {!onClose && fullView && (
        <a className="account-primary" href={`${apiBase()}/`}>
          Open Board
        </a>
      )}
      {message && <p role="status">{message}</p>}
      {human ? (
        <HumanManagement
          user={user}
          fullView={fullView}
          requests={requests}
          grants={grants}
          code={code}
          busy={busy}
          message={message}
          issue={issue}
          onRefresh={() => void manage(refresh)}
          run={run}
        />
      ) : (
        <p>Only a human account can manage agents.</p>
      )}
      <AccountFooter code={code} provider={user.provider} busy={busy} onLogout={() => void run("logout", {}, "")} />
    </section>
  );
}
