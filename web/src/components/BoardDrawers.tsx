import { lazy, Suspense, useMemo, type ReactElement } from "react";
import { shortcutLabel } from "../hooks/shortcutLabels";
import { Icon } from "../primitives/icons";
import { Presence } from "./motion";
import type { BoardHudProps } from "./boardHudProps";

const ActivityDrawer = lazy(() =>
  import("./ActivityDrawer").then((mod) => ({ default: mod.ActivityDrawer })),
);

const TraceTimeline = lazy(() =>
  import("./TraceTimeline").then((mod) => ({ default: mod.TraceTimeline })),
);

export function BoardDrawers({ state, chrome, drawer, onFocusCard }: Pick<BoardHudProps, "state" | "chrome" | "drawer" | "onFocusCard">): ReactElement {
  const { board, client, readonly: readonlyBoard, traceRev } = state;
  const activityOpen = drawer === "activity";
  const timelineOpen = drawer === "timeline";
  const cardIdSet = useMemo(() => new Set(board.cards.map((card) => card.id)), [board.cards]);
  return (
    <>
      <button
        type="button"
        hidden={readonlyBoard}
        className="activity-toggle"
        data-activity-toggle=""
        title={`Activity (${shortcutLabel("⌘⇧H")})`}
        aria-label="Activity"
        aria-expanded={activityOpen}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => chrome.onToggleDrawer("activity")}
      >
        <Icon name="history" size={16} />
      </button>

      {!readonlyBoard && (
        <button
          type="button"
          className="activity-toggle timeline-toggle"
          data-timeline-toggle=""
          title="Agent timeline"
          aria-label="Agent timeline"
          aria-expanded={timelineOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => chrome.onToggleDrawer("timeline")}
        >
          <Icon name="timeline" size={16} />
        </button>
      )}

      <Suspense fallback={null}>
        <Presence show={timelineOpen && !readonlyBoard}>
          {(leaving) => (
            <TraceTimeline
              client={client}
              rev={traceRev}
              cardIds={cardIdSet}
              onFocusCard={onFocusCard}
              onClose={chrome.closeTimeline}
              leaving={leaving}
            />
          )}
        </Presence>
        <Presence show={activityOpen && !readonlyBoard}>
          {(leaving) => (
            <ActivityDrawer
              client={client}
              seq={board.seq}
              revision={state.present()}
              onClose={chrome.closeActivity}
              onRestore={chrome.onRestoreSnapshot}
              leaving={leaving}
            />
          )}
        </Presence>
      </Suspense>
    </>
  );
}
