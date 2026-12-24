import { useEffect, useState } from "react";
import { apiBase } from "../host";
import type { Identity } from "./accountApi";
import { type ConnectorKind, ConnectorTokenForm } from "./ConnectorTokenForm";
import { CopyItem } from "./CopyItem";
import { InstinctVaultCard, instinctPhone } from "./InstinctVaultCard";
import { TokenHandoff } from "./TokenHandoff";
import type { IssuedGrant, AgentGrant, GrantRequest, GrantPermissions } from "./agentGrants";

function ConnectOAuth({ url }: { url: string }) {
  return (
    <article>
      <strong>Connect with OAuth</strong>
      <CopyItem text={url} label="MCP URL" />
      <details>
        <summary>Grok Bot</summary>
        <ol>
          <li>On desktop, open Connect apps → Add a custom connector → Remote HTTPS.</li>
          <li>Enter a name and paste the URL. Leave the headers and OAuth credentials blank.</li>
          <li>Add the plugin and choose Authenticate.</li>
        </ol>
      </details>
      <details>
        <summary>Claude Code</summary>
        <CopyItem text={`claude mcp add --transport http draugh ${url}`} label="add command" />
        <CopyItem text="claude mcp login draugh" label="login command" />
      </details>
      <details>
        <summary>Codex</summary>
        <CopyItem text={`codex mcp add draugh --url ${url}`} label="add command" />
      </details>
      <p>Draugh asks you to name the client and choose its permissions. Have it call get_identity to check.</p>
    </article>
  );
}

const resolveVaultUrl = (user: Identity) => {
  if (user.mcpUrl) return new URL("/agent", user.mcpUrl).href;
  return user.provider === "cloudflare" ? location.origin + apiBase() : undefined;
};

const resolveHandoffUrl = (issued: IssuedGrant, user: Identity, vaultUrl?: string) => {
  if (issued.apiOnly) return vaultUrl;
  if (issued.remoteMcp) return user.mcpUrl;
  return user.provider === "exe.dev" ? undefined : location.origin + apiBase() + "/mcp";
};

function confirmReplace(grant: AgentGrant | undefined, instance: string): boolean {
  if (!grant) return true;
  return window.confirm("Replace the token for " + instance + "? The previous token will stop working immediately.");
}

export function AgentTokens({
  user,
  grants,
  busy,
  issue,
}: {
  user: Identity;
  grants: AgentGrant[];
  busy: boolean;
  issue: (request: GrantRequest) => Promise<IssuedGrant | undefined>;
}) {
  const [connector, setConnector] = useState<ConnectorKind>("other");
  const [issued, setIssued] = useState<IssuedGrant>();
  const existing = (id: string) => grants.find((g) => g.instance === id);
  const create = async (instance: string, access: GrantPermissions, remoteMcp: boolean, apiOnly = false) => {
    const grant = existing(instance);
    if (!confirmReplace(grant, instance)) return;
    const request: GrantRequest = { instance, ...access, remoteMcp, replace: grant?.approvedAt };
    setIssued(await issue(apiOnly ? { ...request, apiOnly: true } : request));
  };
  const activeIssued = issued && existing(issued.instance)?.approvedAt === issued.approvedAt ? issued : undefined;
  useEffect(() => {
    if (issued && !activeIssued) setIssued(undefined);
  }, [issued, activeIssued]);
  const vaultUrl = resolveVaultUrl(user);
  if (activeIssued) {
    return (
      <TokenHandoff
        issued={activeIssued}
        connector={connector}
        url={resolveHandoffUrl(activeIssued, user, vaultUrl)}
        done={() => setIssued(undefined)}
      />
    );
  }
  return (
    <div>
      {user.oauth && <ConnectOAuth url={user.mcpUrl ?? location.origin + apiBase() + "/mcp"} />}
      <InstinctVaultCard
        vaultUrl={vaultUrl}
        existingVault={existing(instinctPhone)}
        busy={busy}
        onCreate={(access) => create(instinctPhone, access, Boolean(user.mcpUrl), true)}
      />
      <ConnectorTokenForm
        user={user}
        connector={connector}
        setConnector={setConnector}
        hasGrant={(id) => Boolean(existing(id))}
        busy={busy}
        onCreate={(id, access, remoteMcp) => create(id, access, remoteMcp)}
      />
    </div>
  );
}
