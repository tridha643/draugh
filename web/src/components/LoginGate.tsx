import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { apiBase } from "../host";
import type { Identity } from "./accountApi";
import "./account.css";

const AccountPanel = lazy(() => import("./Account").then((m) => ({ default: m.AccountPanel })));
const OAuthReview = lazy(() => import("./OAuthReview").then((m) => ({ default: m.OAuthReview })));
const IDENTITY_TIMEOUT_MS = 10_000;
const loading = <p role="status">Loading…</p>;
const Session = createContext<Identity | null>(null);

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

async function fetchIdentity(): Promise<Identity | "refused" | "unreachable"> {
  try {
    const response = await fetch(`${apiBase()}/auth/me`, { cache: "no-store", signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS) });
    if (response.status === 401) return "refused";
    return response.ok ? await response.json() : "unreachable";
  } catch {
    return "unreachable";
  }
}

function useLoginSession(enabled: boolean) {
  const [user, setUser] = useState<Identity | null>(null);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState(false);
  const current = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let checking = false;
    const stop = (message: string) => {
      active = false;
      setRefused(true);
      setError(message);
    };
    // why: any refused request asks again here, so the Board stays up until the server says it no longer knows this person.
    const check = async () => {
      if (!active || checking) return;
      checking = true;
      const next = await fetchIdentity();
      checking = false;
      if (!active) return;
      if (next === "refused") {
        stop("Check that you’re signed in with an allowed account, then reopen this link.");
      } else if (next === "unreachable") {
        if (!current.current) setError("Draugh couldn’t verify your connection. Reconnect and try again.");
      } else if (current.current && current.current !== next.instance) {
        stop("Your account changed. Reload to continue with the new account.");
      } else {
        current.current = next.instance;
        setUser(next);
        setError("");
      }
    };
    window.addEventListener("draugh:unauthorized", check);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 60000);
    void check();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("draugh:unauthorized", check);
    };
  }, [enabled]);
  return { user, error, refused };
}

function AccessRecovery({ error }: { error: string }) {
  return (
    <main className="account-page">
      <section className="account-panel">
        <h1>{error ? "Check your Draugh access" : "Checking access…"}</h1>
        {error && (
          <>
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
          </>
        )}
      </section>
    </main>
  );
}

export function LoginGate({ children }: { children: ReactNode }) {
  const path = location.pathname.replace(/\/$/, "");
  const account = path === `${apiBase()}/login` || path === `${apiBase()}/approve`;
  const enabled = account || !!document.querySelector('meta[name="draugh-login"]');
  const { user, error, refused } = useLoginSession(enabled);
  if (!enabled) return children;
  if (refused) return <AccessRecovery error={error} />;
  if (!account) return <Session.Provider value={user}>{children}</Session.Provider>;
  if (error || !user) return <AccessRecovery error={error} />;
  const params = new URLSearchParams(location.search);
  const oauth = params.get("oauth");
  return (
    <main className="account-page">
      <Suspense fallback={loading}>
        {oauth ? (
          <OAuthReview request={oauth} user={user} />
        ) : (
          <AccountPanel user={user} code={params.get("code") ?? undefined} />
        )}
      </Suspense>
    </main>
  );
}

export function AccountButton() {
  const user = useContext(Session);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  if (!user) return null;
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
        <span>{user.instance}</span>
        <span>Account</span>
      </button>
      <dialog
        aria-label="Account"
        ref={dialog}
        className="account-dialog"
        onClose={() => setOpen(false)}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open && (
          <Suspense fallback={loading}>
            <AccountPanel user={user} onClose={() => dialog.current?.close()} />
          </Suspense>
        )}
      </dialog>
    </>
  );
}
