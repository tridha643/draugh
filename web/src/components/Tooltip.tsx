import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import { createTooltipSession, type ShownTooltip } from "../engine/tooltipSession";

/** One session for the whole chrome, so warmth carries from the dock to the view controls to the selection toolbar. */
const session = createTooltipSession();

export interface TooltipGroup {
  readonly enter: (id: string, text: string, shortcut?: string) => void;
  readonly leave: (id: string) => void;
  readonly dismiss: () => void;
}

/**
 * A toolbar's write-only handle on the shared tooltip session. Because it never subscribes to active-tooltip
 * changes, hovering across chrome buttons never re-renders the toolbar or its sibling buttons — only the
 * individual `TooltipBubble` whose `id` turned on or off renders. Unmounting mid-hover hides the tooltip it owns.
 */
export function useTooltipGroup(): TooltipGroup {
  const lastRef = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (lastRef.current !== null) session.leave(lastRef.current);
    },
    [],
  );
  const enter = useCallback((id: string, text: string, shortcut?: string) => {
    lastRef.current = id;
    session.enter({ id, text, shortcut });
  }, []);
  return useMemo(() => ({ enter, leave: session.leave, dismiss: session.dismiss }), [enter]);
}

function renderBubble(item: ShownTooltip | null): ReactElement | null {
  if (!item) return null;
  return (
    <span className="dock-tooltip" role="tooltip" data-instant={item.instant || undefined}>
      <span>{item.text}</span>
      {item.shortcut && <kbd className="dock-tooltip__kbd">{item.shortcut}</kbd>}
    </span>
  );
}

/** Subscribes narrowly to one tooltip id so unrelated chrome buttons perform 0 renders on hover. */
export const TooltipBubble = memo(function TooltipBubble({ id, item }: { readonly id?: string; readonly item?: ShownTooltip | null }): ReactElement | null {
  const subscribe = useCallback((listener: () => void) => (id !== undefined ? session.subscribeFor(id, listener) : () => undefined), [id]);
  const getSnapshot = useCallback(() => (id !== undefined ? session.currentFor(id) : null), [id]);
  const live = useSyncExternalStore(subscribe, getSnapshot, () => null);
  useEffect(() => {
    if (id === undefined) return;
    return () => session.leave(id);
  }, [id]);
  return renderBubble(id !== undefined ? live : (item ?? null));
});
