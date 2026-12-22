import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { relativeTime, snapshotLabel, type BoardSnapshot } from "../engine/activity";
import type { DeskClient } from "../engine/server-sync/deskClient";
import { Icon } from "./icons";
import { staggerStyle } from "./motion";

interface ActivityDrawerProps {
  readonly client: DeskClient;
  /** Board `seq`: the list refetches whenever it moves while the drawer is open. */
  readonly seq: number;
  /** Local board identity: this browser's own edits (which SSE never echoes) refetch once their save has settled. */
  readonly revision: unknown;
  readonly onClose: () => void;
  readonly onRestore: (snapshot: BoardSnapshot) => Promise<void>;
  /** Playing its exit: inert, sliding back out to the right. */
  readonly leaving?: boolean;
}

type Feed = { readonly status: "loading" } | { readonly status: "offline" } | { readonly status: "ready"; readonly snapshots: readonly BoardSnapshot[] };

/** Right-side Activity drawer: board snapshots newest first, each prior one restorable in one click. */
/** Debounced saves (canvas, notes) reach the server about a second after a local edit. */
const LOCAL_EDIT_SETTLE_MS = 1200;

export const ActivityDrawer = memo(function ActivityDrawer({ client, seq, revision, onClose, onRestore, leaving = false }: ActivityDrawerProps): ReactElement {
  const [feed, setFeed] = useState<Feed>({ status: "loading" });
  const [restoring, setRestoring] = useState<string | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const now = Date.now();

  const seqRef = useRef<number | null>(null);
  useEffect(() => {
    let alive = true;
    // First open and server `seq` moves fetch now; a local edit waits for its debounced save.
    const delay = seqRef.current === seq ? LOCAL_EDIT_SETTLE_MS : 0;
    seqRef.current = seq;
    const timer = setTimeout(() => {
      void client.boardHistory().then((snapshots) => {
        if (alive) setFeed(snapshots ? { status: "ready", snapshots } : { status: "offline" });
      });
    }, delay);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, seq, revision]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    const onDown = (e: PointerEvent): void => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && !rootRef.current?.contains(target) && !target.closest("[data-activity-toggle]")) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose]);

  const restore = (snapshot: BoardSnapshot): void => {
    setRestoring(snapshot.sha);
    void onRestore(snapshot).finally(() => setRestoring(null));
  };

  return (
    <aside ref={rootRef} className="activity" data-toolbar-avoid="" data-activity-drawer="" data-leaving={leaving || undefined} inert={leaving} aria-label="Board activity" onPointerDown={(e) => e.stopPropagation()}>
      <header className="activity__head">
        <span className="activity__title">Activity</span>
        <button type="button" className="activity__close" aria-label="Close activity" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      {feed.status === "loading" && <p className="activity__empty">Loading…</p>}
      {feed.status === "offline" && <p className="activity__empty">Couldn’t load the history.</p>}
      {feed.status === "ready" && feed.snapshots.length === 0 && <p className="activity__empty">No snapshots yet.</p>}
      {feed.status === "ready" && feed.snapshots.length > 0 && (
        <ol className="activity__list">
          {feed.snapshots.map((s, i) => (
            <li key={s.sha} className="activity__item" style={staggerStyle(i)} data-snapshot={s.sha} data-head={s.isHead || undefined}>
              <span className="activity__label">{snapshotLabel(s.message)}</span>
              <span className="activity__meta">
                <span>{relativeTime(s.at, now)}</span>
                <span className="activity__author">{s.author}</span>
                <code className="activity__sha">{s.shortSha}</code>
              </span>
              {s.isHead ? (
                <span className="activity__badge">Current</span>
              ) : (
                <button type="button" className="activity__restore" disabled={restoring !== null} onClick={() => restore(s)}>
                  {restoring === s.sha ? "Restoring…" : "Restore"}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
});
