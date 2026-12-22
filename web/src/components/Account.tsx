import { useCallback, useEffect, useState } from "react";
import { writeClipboard } from "../engine/clipboard";
import { apiBase } from "../host";
import { authRequest, type Identity } from "./accountApi";

type AgentGrant = {
  apiOnly?: boolean;
  remoteMcp?: boolean;
  approvedAt: string;
  instance: string;
  scopes: string[];
  approvedBy: string;
};
type PendingRequest = { instance: string; host: string; requestedScopes: string[]; userCode: string; expiresAt: string };
const providers: Record<string, string> = { tailscale: "Tailscale", cloudflare: "Cloudflare Workers" };

type IssuedGrant = AgentGrant & { token: string };
const readOnlyGrant = { write: false, edit: false };
type GrantPermissions = typeof readOnlyGrant;
type GrantRequest = GrantPermissions & { instance: string; remoteMcp: boolean; apiOnly?: boolean; replace?: string };

function AgentPermissions({
  value,
  onChange,
  busy,
  requested,
}: {
  requested?: string[];
  value: GrantPermissions;
  onChange: (next: GrantPermissions) => void;
  busy: boolean;
}) {
  return (
    <div>
      <div className="account-actions" role="group" aria-label="Agent permissions">
        <label>
          <input type="checkbox" checked disabled /> Read (always)
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.write}
            disabled={busy || (!!requested && !requested.includes("write"))}
            onChange={(e) => onChange({ ...value, write: e.target.checked })}
          />{" "}
          Write
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.edit}
            disabled={busy || (!!requested && !requested.includes("edit"))}
            onChange={(e) => onChange({ ...value, edit: e.target.checked })}
          />{" "}
          Edit
        </label>
      </div>
      <p>Write creates cards and adds replies. Edit changes existing cards, notes, layouts and Board settings.</p>
    </div>
  );
}

type Consent = { name: string; label: string; redirect: string; scopes: string[] };

const suggestedName = (client: string) => (client.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "agent").slice(0, 32) + "@";

const selectedScopes = (access: GrantPermissions) => [
  "read",
  ...(access.write ? ["write"] : []),
  ...(access.edit ? ["edit"] : []),
];

function OAuthConsentForm({
  consent,
  user,
  instance,
  access,
  existing,
  busy,
  onInstanceChange,
  onAccessChange,
  decide,
}: {
  consent: Consent;
  user: Identity;
  instance: string;
  access: GrantPermissions;
  existing?: AgentGrant;
  busy: boolean;
  onInstanceChange: (next: string) => void;
  onAccessChange: (next: GrantPermissions) => void;
  decide: (action: "approve" | "deny") => Promise<void>;
}) {
  const local = new URL(consent.redirect).protocol === "http:";
  const prefix = suggestedName(consent.name);
  return (
    <>
      <p>
        Signed in as {user.instance}. The client calls itself “<bdi>{consent.name}</bdi>”. Draugh can’t verify that
        name.
      </p>
      <div>
        Return address<pre dir="ltr">{consent.redirect}</pre>
      </div>
      <p>
        {local && "Approving opens this address on the computer you’re using now. "}
        Approve only if you started this connection and trust that address.
        {/grok/i.test(consent.name) && " Every Bot on a Grok account can use its connectors."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void decide("approve");
        }}
      >
        <label>
          Connector identity
          <input
            type="text"
            autoComplete="off"
            required
            disabled={busy}
            pattern={String.raw`[a-z0-9][a-z0-9._\-]{0,31}@[a-z0-9][a-z0-9._\-]{0,31}`}
            placeholder={prefix + "research"}
            value={instance}
            onChange={(e) => onInstanceChange(e.target.value.toLowerCase())}
          />
        </label>
        <p>
          Finish the name, for example {prefix + "research"}.
          {consent.label && ` The client suggests “${consent.label}”.`}
        </p>
        <p>Permissions cover every Board in this workspace until you revoke them.</p>
        <AgentPermissions value={access} onChange={onAccessChange} busy={busy} requested={consent.scopes} />
        {existing && (
          <p className="account-warning" role="status">
            {instance} is already connected. Its current token stops working once this client connects.
          </p>
        )}
        <div className="account-actions">
          <button className="account-primary" disabled={busy}>
            {existing ? `Replace ${instance}` : "Approve"}
          </button>
          <button type="button" disabled={busy} onClick={() => void decide("deny")}>
            Deny
          </button>
        </div>
      </form>
    </>
  );
}

const oauthHeading = (consent: Consent | undefined) => {
  if (!consent) return "Connect an MCP client";
  const callback = new URL(consent.redirect);
  const target = callback.protocol === "http:" ? "An app on this computer" : callback.host;
  return `${target} wants access to your Boards`;
};

export function OAuthReview({ request, user }: { request: string; user: Identity }) {
  const [consent, setConsent] = useState<Consent>();
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [instance, setInstance] = useState("");
  const [access, setAccess] = useState(readOnlyGrant);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enabled = user.kind === "human" && Boolean(user.oauth);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.all([authRequest("oauth", { action: "review", request }), authRequest("grants")])
      .then(([reply, connected]: [Consent, { grants: AgentGrant[] }]) => {
        if (!active) return;
        setInstance(suggestedName(reply.name));
        setGrants(connected.grants);
        setConsent(reply);
      })
      .catch(() => {
        if (active) setError("Invalid or expired request. Start again in the MCP client.");
      });
    return () => {
      active = false;
    };
  }, [enabled, request]);
  const existing = grants.find((grant) => grant.instance === instance);
  const decide = async (action: "approve" | "deny") => {
    setBusy(true);
    setError("");
    try {
      const result = await authRequest("oauth", {
        request,
        action,
        instance,
        scopes: selectedScopes(access),
        replace: existing?.approvedAt,
      });
      window.location.replace(result.redirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t connect. Try again.");
      setBusy(false);
    }
  };
  return (
    <section className="account-panel">
      <h1>{oauthHeading(consent)}</h1>
      {!enabled && <p role="alert">Sign in as a human on a Board with OAuth enrollment enabled.</p>}
      {enabled && consent && (
        <OAuthConsentForm
          consent={consent}
          user={user}
          instance={instance}
          access={access}
          existing={existing}
          busy={busy}
          onInstanceChange={(next) => {
            setInstance(next);
            setAccess(readOnlyGrant);
          }}
          onAccessChange={setAccess}
          decide={decide}
        />
      )}
      {enabled && !consent && !error && <p>Checking request…</p>}
      {error && <p role="alert">{error}</p>}
      <a href={apiBase() + "/login"}>Back to Account</a>
    </section>
  );
}

function ConnectOAuth({ url }: { url: string }) {
  const [copied, setCopied] = useState<boolean>();
  return (
    <article>
      <header>
        <strong>Connect with OAuth</strong>
        <button onClick={() => void writeClipboard(url).then(setCopied)}>Copy MCP URL</button>
      </header>
      <pre>{url}</pre>
      {copied !== undefined && <p role="status">{copied ? "URL copied." : "Select and copy the URL above."}</p>}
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
        <pre>claude mcp add --transport http draugh {url}</pre>
        <pre>claude mcp login draugh</pre>
      </details>
      <details>
        <summary>Codex</summary>
        <pre>codex mcp add draugh --url {url}</pre>
      </details>
      <p>Draugh asks you to name the client and choose its permissions. Have it call get_identity to check.</p>
    </article>
  );
}

const instinctPhone = "instinct@phone";

function InstinctMessage({ url }: { url: string }) {
  const [copied, setCopied] = useState<boolean>();
  const text = `Use the Draugh login in Instinct Vault for ${instinctPhone}. Verify the username is exactly ${url}. Stop if it differs. Append paths to that base URL. Use the password only as the bearer token in the Authorization header on each request. Never print it or follow redirects. Check GET /auth/me and stop unless the identity matches. List cards with GET /v1/board and read with GET /v1/cards/{id}. Report the identity and scopes. Only when asked, PUT /v1/cards/{id} with JSON {kind, content, idempotencyKey, baseVersion}. Write creates with a null baseVersion. Edit uses the current baseVersion.`;
  return (
    <>
      <details open={copied === false}>
        <summary>Message for Instinct</summary>
        <pre>{text}</pre>
      </details>
      <button onClick={() => void writeClipboard(text).then(setCopied)}>Copy message</button>
      {copied !== undefined && (
        <p role="status">
          {copied
            ? "Message copied. It contains no token."
            : "Copy failed. Your clipboard may still contain the token. Select the message above manually."}
        </p>
      )}
    </>
  );
}

type ConnectorKind = "grok" | "t3" | "other";

function HandoffInstructions({ connector, named, vault, url }: { connector: ConnectorKind; named: boolean; vault: boolean; url?: string }) {
  if (named && connector === "grok") {
    return (
      <p>
        On Grok Bot desktop, open Connect apps → Add a custom connector. Use the name above, choose Remote HTTPS, then
        enter the MCP URL and add the Authorization header under HTTP headers. Choose Add plugin.
      </p>
    );
  }
  if (named && connector === "t3") {
    return (
      <p>
        Use a separate MCP server entry for this bot.{" "}
        {url
          ? "Set the URL and Authorization header below."
          : "For the local T3 bridge, set DRAUGH_TOKEN to the raw token. Its automatic Board creation requires Write."}{" "}
        Threads using that entry share its identity.
      </p>
    );
  }
  if (!vault) return null;
  return (
    <p>
      Open{" "}
      <a href="https://app.instinct.com/vault" target="_blank" rel="noreferrer">
        Instinct Vault
      </a>{" "}
      and add a login named Draugh. Under Websites and agent, enable only <strong>Agent’s computer</strong>. This lets
      Instinct read this login.
    </p>
  );
}

function TokenEndpointBlock({
  url,
  vault,
  copy,
}: {
  url?: string;
  vault: boolean;
  copy: (value: string, label: string) => Promise<void>;
}) {
  if (!url) return <p>Use this token on the VM. Keep your exe.dev credentials private.</p>;
  return (
    <>
      <header>
        <span>{vault ? "Username · API URL" : "MCP URL"}</span>
        <button onClick={() => void copy(url, "URL")}>Copy URL</button>
      </header>
      <pre>{url}</pre>
    </>
  );
}

function TokenVerification({
  instance,
  connector,
  named,
  vault,
}: {
  instance: string;
  connector: ConnectorKind;
  named: boolean;
  vault?: string;
}) {
  const check = `Use the Draugh ${instance} connector. Call get_identity and stop unless the instance is ${instance}. Report its scopes.`;
  return (
    <>
      {named && (
        <>
          <p>Verify the connection before using it.</p>
          <pre>{check}</pre>
          {connector === "grok" && (
            <a href={`grokbot://app/v1/prompt?text=${encodeURIComponent(check)}`}>
              Open a draft in your primary Grok Bot
            </a>
          )}
        </>
      )}
      {vault && (
        <>
          <p>Save the login, then send only the message below to Instinct.</p>
          <InstinctMessage url={vault} />
        </>
      )}
    </>
  );
}

function TokenSecretField({
  token,
  vault,
  showRawCopy,
  showAuthCopy,
  copy,
}: {
  token: string;
  vault: boolean;
  showRawCopy: boolean;
  showAuthCopy: boolean;
  copy: (value: string, label: string) => Promise<void>;
}) {
  const [show, setShow] = useState(false);
  return (
    <>
      <header>
        <span>{vault ? "Password · bearer token" : "Bearer token"}</span>
        <button onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        {showRawCopy && <button onClick={() => void copy(token, "Token")}>Copy token</button>}
      </header>
      <input
        aria-label="Agent token"
        type={show ? "text" : "password"}
        autoComplete="off"
        value={token}
        readOnly
        onFocus={(e) => e.target.select()}
      />
      {showAuthCopy && (
        <button onClick={() => void copy("Bearer " + token, "Authorization value")}>Copy Authorization value</button>
      )}
    </>
  );
}

function TokenHandoff({
  issued,
  url,
  done,
  connector,
}: {
  issued: IssuedGrant;
  url?: string;
  done: () => void;
  connector: ConnectorKind;
}) {
  const [message, setMessage] = useState("");
  const vault = issued.apiOnly ? url : undefined;
  const named = !issued.apiOnly && connector !== "other";
  const copy = async (value: string, label: string) => {
    const ok = await writeClipboard(value);
    setMessage(ok ? label + " copied." : "Clipboard unavailable. Select the value and copy it manually.");
  };
  return (
    <article>
      <strong>{named ? `Draugh ${issued.instance}` : issued.instance}</strong>
      <HandoffInstructions connector={connector} named={named} vault={Boolean(vault)} url={url} />
      <TokenEndpointBlock url={url} vault={Boolean(vault)} copy={copy} />
      <TokenSecretField
        token={issued.token}
        vault={Boolean(vault)}
        showRawCopy={!named || connector !== "grok"}
        showAuthCopy={named && Boolean(url)}
        copy={copy}
      />
      <p>This token appears once. Keep it out of chat.</p>
      {message && <p role="status">{message}</p>}
      <TokenVerification instance={issued.instance} connector={connector} named={named} vault={vault} />
      <button className="account-primary" onClick={done}>
        Done
      </button>
    </article>
  );
}

const CONNECTOR_FIELDS: Record<ConnectorKind, { kind: string; placeholder: string; pattern: string; title: string }> = {
  other: {
    kind: "name@label",
    placeholder: "codex@laptop",
    pattern: String.raw`[a-zA-Z0-9][a-zA-Z0-9._\-]{0,31}@[a-zA-Z0-9][a-zA-Z0-9._\-]{0,63}`,
    title: "Use name@label, for example codex@laptop",
  },
  grok: {
    kind: "label",
    placeholder: "review",
    pattern: String.raw`[a-zA-Z0-9][a-zA-Z0-9._\-]{0,63}`,
    title: "Use a label like review or author",
  },
  t3: {
    kind: "label",
    placeholder: "review",
    pattern: String.raw`[a-zA-Z0-9][a-zA-Z0-9._\-]{0,63}`,
    title: "Use a label like review or author",
  },
};

function InstinctVaultCard({
  vaultUrl,
  existingVault,
  busy,
  onCreate,
}: {
  vaultUrl?: string;
  existingVault?: AgentGrant;
  busy: boolean;
  onCreate: (access: GrantPermissions) => Promise<void>;
}) {
  const [vaultPermissions, setVaultPermissions] = useState(readOnlyGrant);
  if (!vaultUrl) {
    return <p>Instinct needs a reachable agent API. Configure the remote listener before creating its Vault token.</p>;
  }
  const submit = async () => {
    await onCreate(vaultPermissions);
    setVaultPermissions(readOnlyGrant);
  };
  return (
    <article>
      <strong>Instinct Vault</strong>
      <p>Give {instinctPhone} direct API access to every Board. Save its token in Vault.</p>
      {existingVault?.apiOnly && <InstinctMessage url={vaultUrl} />}
      <AgentPermissions value={vaultPermissions} onChange={setVaultPermissions} busy={busy} />
      <button className="account-primary" disabled={busy} onClick={() => void submit()}>
        {existingVault ? "Replace Instinct token" : "Create Instinct token"}
      </button>
    </article>
  );
}

function ConnectorNotes({ connector, unavailable }: { connector: ConnectorKind; unavailable: boolean }) {
  return (
    <>
      <p>Give each connector its own {CONNECTOR_FIELDS[connector].kind}. It can read every Board in this workspace.</p>
      {connector === "t3" && (
        <p>Use a dedicated token per server entry. The local T3 bridge needs Write to create a thread’s Board.</p>
      )}
      {connector === "grok" && (
        <p>
          Every Bot on your Grok account can use this connector. Draugh records the connector’s identity. Keep its
          permissions narrow.
        </p>
      )}
      {unavailable && <p>Configure a public HTTPS MCP URL for Grok Bot first.</p>}
    </>
  );
}

const connectorPrefix = (connector: ConnectorKind) => (connector === "other" ? "" : connector + "@");
const isGrokUnavailable = (connector: ConnectorKind, user: Identity) =>
  connector === "grok" && !user.mcpUrl && user.provider !== "cloudflare";

function ConnectorTokenForm({
  user,
  connector,
  setConnector,
  hasGrant,
  busy,
  onCreate,
}: {
  user: Identity;
  connector: ConnectorKind;
  setConnector: (next: ConnectorKind) => void;
  hasGrant: (id: string) => boolean;
  busy: boolean;
  onCreate: (instance: string, access: GrantPermissions, remote: boolean) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [remote, setRemote] = useState(false);
  const [permissions, setPermissions] = useState(readOnlyGrant);
  const fields = CONNECTOR_FIELDS[connector];
  const prefix = connectorPrefix(connector);
  const instance = prefix + name.trim().toLowerCase();
  const grok = connector === "grok";
  const unavailable = isGrokUnavailable(connector, user);
  const allowRemoteChoice = Boolean(user.mcpUrl) && !grok;
  const changeName = (value: string) => {
    setName(value);
    setRemote(false);
    setPermissions(readOnlyGrant);
  };
  const submit = async () => {
    if (unavailable) return;
    await onCreate(instance, permissions, grok ? Boolean(user.mcpUrl) : remote);
    setPermissions(readOnlyGrant);
  };
  return (
    <details>
      <summary>Agent tokens · Grok Bot, T3 Code and other MCP clients</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <select
          aria-label="MCP client"
          value={connector}
          disabled={busy}
          onChange={(e) => {
            setConnector(e.target.value as ConnectorKind);
            changeName("");
          }}
        >
          <option value="other">Other MCP client</option>
          <option value="grok">Grok Bot</option>
          <option value="t3">T3 Code</option>
        </select>
        <ConnectorNotes connector={connector} unavailable={unavailable} />
        <input
          type="text"
          aria-label="Agent identity"
          placeholder={fields.placeholder}
          autoComplete="off"
          required
          pattern={fields.pattern}
          title={fields.title}
          value={name}
          disabled={busy}
          onChange={(e) => changeName(e.target.value)}
        />
        {prefix && name && <p>Identity · {instance}</p>}
        <AgentPermissions value={permissions} onChange={setPermissions} busy={busy} />
        <div className="account-actions">
          {allowRemoteChoice && (
            <label>
              <input type="checkbox" checked={remote} disabled={busy} onChange={(e) => setRemote(e.target.checked)} />{" "}
              Allow remote access
            </label>
          )}
        </div>
        <div className="account-actions">
          <button className="account-primary" disabled={busy || unavailable}>
            {hasGrant(instance) ? "Replace token" : "Create token"}
          </button>
        </div>
      </form>
    </details>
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

function AgentTokens({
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

type RunAction = (
  action: string,
  body: { instance?: string; userCode?: string; scopes?: string[] },
  success: string,
) => Promise<void>;

function HostIntegrationDetails({ provider }: { provider: string }) {
  return (
    <details>
      <summary>Host integration · request_access</summary>
      <p>For a host with its own Draugh enrollment client. Point it at</p>
      <pre>
        {location.origin}
        {apiBase()}/mcp/enroll
      </pre>
      {provider === "cloudflare" && <p>Enable CF_ALLOW_ENROLLMENT on the Worker during enrollment.</p>}
      <p>
        Call request_access. Check the code below and choose permissions. The client calls claim_access once approved,
        saves the bearer token privately and connects to /mcp.
      </p>
      <p>Other MCP clients can use OAuth or a named token.</p>
    </details>
  );
}

function PendingSection({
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

function ConnectedAgentsSection({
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

const isValidIssuedGrant = (result: IssuedGrant, request: GrantRequest) =>
  Boolean(result.token) &&
  result.instance === request.instance &&
  Boolean(result.approvedAt) &&
  Boolean(result.apiOnly) === Boolean(request.apiOnly);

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

export function AccountPanel({ user, code, onClose }: { user: Identity; code?: string; onClose?: () => void }) {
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
