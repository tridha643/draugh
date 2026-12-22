import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { apiBase } from "../host";
import { authRequest, type Identity } from "./accountApi";
import "./account.css";

// The gate loads with every Board. The panels load only when someone opens Account.
const AccountPanel = lazy(() => import("./Account").then((m) => ({ default: m.AccountPanel })));
const OAuthReview = lazy(() => import("./Account").then((m) => ({ default: m.OAuthReview })));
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

function useLoginSession(enabled: boolean) {
  const [user, setUser] = useState<Identity | null>(null);
  const [error, setError] = useState("");
  const current = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const stop = (message: string) => {
      if (!active) return;
      active = false;
      setError(message);
    };
    const check = async () => {
      if (!active) return;
      try {
        const next: Identity = await authRequest("me");
        if (!active) return;
        if (current.current && current.current !== next.instance) {
          stop("Your account changed. Reload to continue with the new account.");
          return;
        }
        current.current = next.instance;
        setUser(next);
        setError("");
      } catch {
        if (active && !current.current) setError("Draugh couldn’t verify your connection. Reconnect and try again.");
      }
    };
    const expired = () => stop("Check that you’re signed in with an allowed account, then reopen this link.");
    window.addEventListener("draugh:unauthorized", expired);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 60000);
    void check();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("draugh:unauthorized", expired);
    };
  }, [enabled]);
  return { user, error };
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
  const { user, error } = useLoginSession(enabled);
  if (!enabled) return children;
  if (error || !user) return <AccessRecovery error={error} />;
  const params = new URLSearchParams(location.search);
  const oauth = params.get("oauth");
  if (account) {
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
  return <Session.Provider value={user}>{children}</Session.Provider>;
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
