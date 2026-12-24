import { useState } from "react";
import { writeClipboard } from "../engine/clipboard";
import { AgentPermissions } from "./AgentPermissions";
import { type AgentGrant, type GrantPermissions, readOnlyGrant } from "./agentGrants";

export const instinctPhone = "instinct@phone";

export function InstinctMessage({ url }: { url: string }) {
  const [copied, setCopied] = useState<boolean>();
  const text = `Use the Draugh login in Instinct Vault for ${instinctPhone}. Verify the username is exactly ${url}. Stop if it differs. Append paths to that base URL. Use the password only as the bearer token in the Authorization header on each request. Never print it or follow redirects. Check GET /auth/me and stop unless the identity matches. List cards with GET /v1/board and read with GET /v1/cards/{id}. Report the identity and scopes. Only when asked, PUT /v1/cards/{id} with JSON {kind, content, idempotencyKey, baseVersion}. Write creates with a null baseVersion. Edit uses the current baseVersion.`;
  return (
    <>
      <details open={copied === false}>
        <summary>Message for Instinct</summary>
        <pre>{text}</pre>
      </details>
      <button onClick={(e) => void writeClipboard(text, e.currentTarget).then(setCopied)}>Copy message</button>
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

export function InstinctVaultCard({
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
