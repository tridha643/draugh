import { useEffect, useState } from "react";
import { apiBase } from "../host";
import { authRequest, type Identity } from "./accountApi";
import { AgentPermissions } from "./AgentPermissions";
import { type GrantPermissions, type AgentGrant, readOnlyGrant, selectedScopes } from "./agentGrants";

type Consent = { name: string; label: string; redirect: string; scopes: string[] };

const suggestedName = (client: string) => (client.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "agent").slice(0, 32) + "@";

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
