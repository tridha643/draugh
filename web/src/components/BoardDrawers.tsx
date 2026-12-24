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

interface DrawerToggleProps {
  readonly icon: "history" | "timeline";
  readonly label: string;
  readonly shortcut?: string;
  readonly open: boolean;
  readonly onClick: () => void;
}

function DrawerToggle({ icon, label, shortcut, open, onClick }: DrawerToggleProps): ReactElement {
  return (
    <button
      type="button"
      className={`activity-toggle ${icon}-toggle`}
      title={shortcut ? `${label} (${shortcutLabel(shortcut)})` : label}
      aria-label={label}
      aria-expanded={open}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

export function BoardDrawers({ state, chrome, drawer, onFocusCard }: Pick<BoardHudProps, "state" | "chrome" | "drawer" | "onFocusCard">): ReactElement {
  const { board, client, readonly: readonlyBoard, traceRev } = state;
  const activityOpen = drawer === "activity";
  const timelineOpen = drawer === "timeline";
  const cardIdSet = useMemo(() => new Set(board.cards.map((card) => card.id)), [board.cards]);
  const cardTitles = useMemo(() => new Map(board.cards.map((card) => [card.id, card.title])), [board.cards]);
  return (
    <>
      {!readonlyBoard && (
        <>
          <DrawerToggle icon="history" label="Activity" shortcut="⌘⇧H" open={activityOpen} onClick={() => chrome.onToggleDrawer("activity")} />
          <DrawerToggle icon="timeline" label="Agent timeline" open={timelineOpen} onClick={() => chrome.onToggleDrawer("timeline")} />
        </>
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
              cardTitles={cardTitles}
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
