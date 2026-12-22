import { useEffect, useRef, useState, type ReactElement } from "react";
import { relativeAge, type FeedItem, type WorkspaceClient } from "../engine/workspace";
import { Icon } from "./icons";
import { staggerStyle } from "./motion";
import { useRovingMenu } from "./useRovingMenu";

interface FeedPanelProps {
  readonly client: WorkspaceClient;
  readonly activeBoardId: string;
  readonly unread: ReadonlySet<string>;
  /** Bumped on every board activity so an open feed stays live. */
  readonly refreshKey: number;
  readonly onSelect: (boardId: string, cardId: string) => void;
  readonly onClose: () => void;
  /** Playing its exit: inert while the scrim and panel fade away. */
  readonly leaving?: boolean;
}

type FeedState = { readonly kind: "loading" } | { readonly kind: "failed" } | { readonly kind: "ready"; readonly items: readonly FeedItem[] };

const FEED_ITEMS = "[data-feed-item]";

/** "Recent across boards": the newest cards on every active board, newest first; picking one opens its board at that card. */
export function FeedPanel({ client, activeBoardId, unread, refreshKey, onSelect, onClose, leaving = false }: FeedPanelProps): ReactElement {
  const [state, setState] = useState<FeedState>({ kind: "loading" });
  const panelRef = useRef<HTMLElement>(null);
  const onListKey = useRovingMenu(panelRef, FEED_ITEMS, FEED_ITEMS);

  useEffect(() => {
    let live = true;
    void client.feed().then((items) => {
      if (live) setState(items === null ? { kind: "failed" } : { kind: "ready", items });
    });
    return () => {
      live = false;
    };
  }, [client, refreshKey]);

  // The list mounts after the first load, so focus its first row then (the roving hook ran before it existed).
  const ready = state.kind === "ready";
  useEffect(() => {
    if (ready && !panelRef.current?.contains(document.activeElement)) panelRef.current?.querySelector<HTMLElement>(FEED_ITEMS)?.focus({ preventScroll: true });
  }, [ready]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);

  const now = Date.now();
  return (
    <div className="feed" role="dialog" aria-modal="true" aria-labelledby="feed-title" data-leaving={leaving || undefined} inert={leaving} onPointerDown={(e) => e.stopPropagation()}>
      <div className="feed__scrim" onClick={onClose} />
      <section ref={panelRef} className="feed__panel" onKeyDown={onListKey}>
        <header className="feed__head">
          <h2 id="feed-title" className="feed__title">
            Recent across boards
          </h2>
          <button type="button" className="ws-icon-btn" aria-label="Close recent cards" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        {state.kind === "loading" && <p className="feed__empty">Loading…</p>}
        {state.kind === "failed" && <p className="feed__empty">Couldn’t load recent cards. Is the daemon running?</p>}
        {state.kind === "ready" && state.items.length === 0 && <p className="feed__empty">No cards on any active board yet.</p>}
        {state.kind === "ready" && state.items.length > 0 && (
          <ol className="feed__list">
            {state.items.map((item, i) => (
              <li key={`${item.boardId}/${item.cardId}`} style={staggerStyle(i)}>
                <button
                  type="button"
                  className="feed__item"
                  data-feed-item=""
                  aria-current={item.boardId === activeBoardId ? "page" : undefined}
                  onClick={() => {
                    onSelect(item.boardId, item.cardId);
                    onClose();
                  }}
                >
                  <span className="feed__card">{item.title}</span>
                  <span className="feed__meta">
                    {unread.has(item.boardId) && <span className="ws-unread-dot" role="img" aria-label="New agent activity" />}
                    <span className="feed__board">{item.boardName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.kind}</span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={item.updatedAt}>{relativeAge(item.updatedAt, now)}</time>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
