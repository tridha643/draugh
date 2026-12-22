import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { relativeTime } from "../engine/activity";
import type { DeskClient } from "../engine/server-sync/deskClient";
import { groupTurns, tallyLabel, tallyTrace, type TraceStep } from "../engine/trace";
import { TraceStepRow, useOpenRows } from "../primitives/TraceCard";
import { Icon } from "./icons";
import { staggerStyle } from "./motion";

interface TraceTimelineProps {
  readonly client: DeskClient;
  /** Bumps on every `trace.updated` event; the feed refetches when it moves. */
  readonly rev: number;
  /** Cards on the board right now: only their steps get a jump link. */
  readonly cardIds: ReadonlySet<string>;
  readonly onFocusCard: (cardId: string) => void;
  readonly onClose: () => void;
  /** Playing its exit: inert, sliding back out to the right. */
  readonly leaving?: boolean;
}

type Feed = { readonly status: "loading" } | { readonly status: "offline" } | { readonly status: "ready"; readonly steps: readonly TraceStep[] };

/** Stays pinned to the newest step unless the reader has scrolled further up than this. */
const PIN_SLACK_PX = 48;

/**
 * Right-side Timeline drawer: the board's agent trace in order, one group per human prompt, with each step's
 * reasoning, replies, and tool calls expandable and linked to the cards they touched. Separate from Activity.
 */
export const TraceTimeline = memo(function TraceTimeline({ client, rev, cardIds, onFocusCard, onClose, leaving = false }: TraceTimelineProps): ReactElement {
  const [feed, setFeed] = useState<Feed>({ status: "loading" });
  const [open, toggle] = useOpenRows();
  const listRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const now = Date.now();

  useEffect(() => {
    let alive = true;
    void client.trace().then((steps) => {
      if (alive) setFeed(steps ? { status: "ready", steps } : { status: "offline" });
    });
    return () => {
      alive = false;
    };
  }, [client, rev]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const steps = feed.status === "ready" ? feed.steps : [];
  const tally = useMemo(() => (steps.length > 0 ? tallyLabel(tallyTrace(steps)) : ""), [steps]);
  const turns = useMemo(() => (steps.length > 0 ? groupTurns(steps) : []), [steps]);
  const indexOf = useMemo(() => new Map(steps.map((step, i) => [step, i])), [steps]);
  useEffect(() => {
    const list = listRef.current;
    if (list && pinnedRef.current) list.scrollTop = list.scrollHeight;
  }, [steps]);

  const onScroll = (): void => {
    const list = listRef.current;
    if (list) pinnedRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < PIN_SLACK_PX;
  };

  const row = (step: TraceStep): ReactElement => {
    const i = indexOf.get(step) ?? 0;
    const linked = step.cardId !== undefined && cardIds.has(step.cardId);
    return <TraceStepRow key={i} index={i} step={step} open={open.has(i)} interactive onToggle={toggle} onFocusCard={linked ? onFocusCard : undefined} />;
  };

  return (
    <aside className="activity timeline" data-toolbar-avoid="" data-timeline-drawer="" data-leaving={leaving || undefined} inert={leaving} aria-label="Agent timeline" onPointerDown={(e) => e.stopPropagation()}>
      <header className="activity__head">
        <span className="activity__title">
          Timeline
          {tally && <span className="timeline__tally">{tally}</span>}
        </span>
        <button type="button" className="activity__close" aria-label="Close timeline" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      {feed.status === "loading" && <p className="activity__empty">Loading…</p>}
      {feed.status === "offline" && <p className="activity__empty">The timeline is unavailable offline.</p>}
      {feed.status === "ready" && steps.length === 0 && (
        <p className="activity__empty">
          No agent activity yet. Run <code>draugh install-hook</code> in a project to sync its Claude Code sessions here.
        </p>
      )}
      {steps.length > 0 && (
        <div ref={listRef} className="timeline__list" onScroll={onScroll}>
          {turns.map((turn, t) => (
            // Pinned to the newest turn at the bottom, so the stagger runs upward from it.
            <section key={t} className="timeline__turn" style={staggerStyle(turns.length - 1 - t)}>
              {turn.prompt && (
                <header className="timeline__prompt">
                  <span className="timeline__who">You</span>
                  <span className="timeline__when">{relativeTime(turn.prompt.timestamp ?? "", now)}</span>
                </header>
              )}
              <ol className="trace-steps">
                {turn.prompt && row(turn.prompt)}
                {turn.steps.map(row)}
              </ol>
            </section>
          ))}
        </div>
      )}
    </aside>
  );
});
