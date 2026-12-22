import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { apiBase } from "../host";
import type { Identity } from "./accountApi";
import "./account.css";

const AccountPanel = lazy(() => import("./Account").then((m) => ({ default: m.AccountPanel })));
const OAuthReview = lazy(() => import("./OAuthReview").then((m) => ({ default: m.OAuthReview })));
const IDENTITY_TIMEOUT_MS = 10_000;
const UNREACHABLE = "Draugh couldn’t verify your connection. Reconnect and try again.";
const loading = <p role="status">Loading…</p>;

function exeLoginUrl() {
  const query = new URLSearchParams(location.search);
  const code = query.get("code");
  const board = query.get("board");
  const base = apiBase();
  const oauth = query.get("oauth");
  const target = oauth
    ? `${base}/login?oauth=${encodeURIComponent(oauth)}`
    : code
      ? `${base}/login?code=${encodeURIComponent(code)}`
      : board
        ? `${base}/?board=${encodeURIComponent(board)}`
        : `${base}/login`;
  return `/__exe.dev/login?redirect=${encodeURIComponent(target)}`;
}

async function fetchIdentity(): Promise<Identity | string> {
  try {
    const response = await fetch(`${apiBase()}/auth/me`, { cache: "no-store", signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS) });
    if (response.status === 401) return "Check that you’re signed in with an allowed account, then reopen this link.";
    return response.ok ? await response.json() : UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}

function AccessRecovery({ error, onClose }: { error: string; onClose?: () => void }) {
  return (
    <section className="account-panel">
      <header>
        <h1>Check your Draugh access</h1>
        {onClose && <button onClick={onClose}>Close</button>}
      </header>
      <p role="alert">{error}</p>
      {location.hostname.endsWith(".exe.xyz") ? (
        <>
          <a className="account-primary" href={exeLoginUrl()}>
            Continue with exe.dev
          </a>
          <p>Choose “Sign in with passkey” on exe.dev. If you’re using the wrong account, sign out first.</p>
          <form method="post" action="/__exe.dev/logout">
            <button>Sign out of exe.dev</button>
          </form>
        </>
      ) : (
        <button onClick={() => location.reload()}>Try again</button>
      )}
    </section>
  );
}

function WithIdentity({ children, onClose }: { children: (user: Identity) => ReactNode; onClose?: () => void }) {
  const [identity, setIdentity] = useState<Identity | string | null>(null);
  useEffect(() => {
    void fetchIdentity().then(setIdentity);
  }, []);
  if (identity === null) return loading;
  if (typeof identity === "string") return <AccessRecovery error={identity} onClose={onClose} />;
  return <Suspense fallback={loading}>{children(identity)}</Suspense>;
}

// why: the host already decides who can open the Board, so only the pages that manage agents ask who is signed in.
export function LoginGate({ children }: { children: ReactNode }) {
  const path = location.pathname.replace(/\/$/, "");
  if (path !== `${apiBase()}/login` && path !== `${apiBase()}/approve`) return children;
  const params = new URLSearchParams(location.search);
  const oauth = params.get("oauth");
  return (
    <main className="account-page">
      <WithIdentity>
        {(user) =>
          oauth ? <OAuthReview request={oauth} user={user} /> : <AccountPanel user={user} code={params.get("code") ?? undefined} />
        }
      </WithIdentity>
    </main>
  );
}

export function AccountButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  if (!document.querySelector('meta[name="draugh-login"]')) return null;
  const close = () => dialog.current?.close();
  return (
    <>
      <button
        type="button"
        className="ws-foot__new account-button"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Account
      </button>
      <dialog
        aria-label="Account"
        ref={dialog}
        className="account-dialog"
        onClose={() => setOpen(false)}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open && <WithIdentity onClose={close}>{(user) => <AccountPanel user={user} onClose={close} />}</WithIdentity>}
      </dialog>
    </>
  );
}
