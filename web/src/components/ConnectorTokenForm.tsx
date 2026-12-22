import { useState } from "react";
import type { Identity } from "./accountApi";
import { AgentPermissions } from "./AgentPermissions";
import { type GrantPermissions, readOnlyGrant } from "./agentGrants";

export type ConnectorKind = "grok" | "t3" | "other";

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

export function ConnectorTokenForm({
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
