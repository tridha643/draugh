import { useRef, useState } from "react";
import { writeClipboard } from "../engine/clipboard";
import type { CopySurface } from "../engine/copySweep";
import type { ConnectorKind } from "./ConnectorTokenForm";
import { CopyItem } from "./CopyItem";
import { InstinctMessage } from "./InstinctVaultCard";
import type { IssuedGrant } from "./agentGrants";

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

function TokenEndpointBlock({ url, vault }: { url?: string; vault: boolean }) {
  if (!url) return <p>Use this token on the VM. Keep your exe.dev credentials private.</p>;
  return (
    <>
      <span>{vault ? "Username · API URL" : "MCP URL"}</span>
      <CopyItem text={url} label="URL" />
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
          <CopyItem text={check} label="check prompt" />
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
  copy: (value: string, label: string, surface: CopySurface) => Promise<void>;
}) {
  const [show, setShow] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <header>
        <span>{vault ? "Password · bearer token" : "Bearer token"}</span>
        <button onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        {showRawCopy && <button onClick={() => void copy(token, "Token", field.current)}>Copy token</button>}
      </header>
      <input
        ref={field}
        aria-label="Agent token"
        type={show ? "text" : "password"}
        autoComplete="off"
        value={token}
        readOnly
        onFocus={(e) => e.target.select()}
      />
      {showAuthCopy && (
        <button onClick={() => void copy("Bearer " + token, "Authorization value", field.current)}>Copy Authorization value</button>
      )}
    </>
  );
}

export function TokenHandoff({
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
  const copy = async (value: string, label: string, surface: CopySurface) => {
    const ok = await writeClipboard(value, surface);
    setMessage(ok ? label + " copied." : "Clipboard unavailable. Select the value and copy it manually.");
  };
  return (
    <article>
      <strong>{named ? `Draugh ${issued.instance}` : issued.instance}</strong>
      <HandoffInstructions connector={connector} named={named} vault={Boolean(vault)} url={url} />
      <TokenEndpointBlock url={url} vault={Boolean(vault)} />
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
