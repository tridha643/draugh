import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import { createTooltipSession, type ShownTooltip } from "../engine/tooltipSession";

/** One session for the whole chrome, so warmth carries from the dock to the view controls to the selection toolbar. */
const session = createTooltipSession();

export interface TooltipGroup {
  readonly active: ShownTooltip | null;
  readonly enter: (id: string, text: string, shortcut?: string) => void;
  readonly leave: (id: string) => void;
  readonly dismiss: () => void;
}

/** A toolbar's handle on the shared tooltip session. Unmounting mid-hover hides the tooltip it owns. */
export function useTooltipGroup(): TooltipGroup {
  const active = useSyncExternalStore(session.subscribe, session.current, () => null);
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
  return useMemo(() => ({ active, enter, leave: session.leave, dismiss: session.dismiss }), [active, enter]);
}

export function TooltipBubble({ item }: { readonly item: ShownTooltip | null }): ReactElement | null {
  if (!item) return null;
  return (
    <span className="dock-tooltip" role="tooltip" data-instant={item.instant || undefined}>
      <span>{item.text}</span>
      {item.shortcut && <kbd className="dock-tooltip__kbd">{item.shortcut}</kbd>}
    </span>
  );
}
