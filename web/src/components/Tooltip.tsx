import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import { createTooltipSession, type ShownTooltip } from "../engine/tooltipSession";

const session = createTooltipSession();

export interface TooltipGroup {
  readonly enter: (id: string, text: string, shortcut?: string) => void;
  readonly leave: (id: string) => void;
  readonly dismiss: () => void;
}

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
