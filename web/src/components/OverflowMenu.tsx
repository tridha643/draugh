import { memo, useEffect, useRef, type ReactElement } from "react";
import type { Tool } from "../types";
import { Icon, type IconName } from "./icons";

export type OverflowAction = "image" | "frame" | "embed" | "autoshape" | "laser" | "bucket" | "lasso" | "text-to-diagram" | "mermaid" | "wireframe";

interface OverflowItem {
  readonly id: OverflowAction;
  readonly icon: IconName;
  readonly label: string;
  readonly key?: string;
  /** Items that arm a canvas tool show as checked while that tool is active. */
  readonly tool?: Tool;
}

export const OVERFLOW_ITEMS: readonly OverflowItem[] = [
  { id: "image", icon: "image", label: "Insert image", key: "9" },
  { id: "frame", icon: "frame", label: "Frame tool", key: "F", tool: "frame" },
  { id: "embed", icon: "embed", label: "Web Embed" },
  { id: "autoshape", icon: "autoshape", label: "Draw to shape", key: "⇧X", tool: "autoshape" },
  { id: "laser", icon: "laser", label: "Laser pointer", key: "K", tool: "laser" },
  { id: "bucket", icon: "bucket", label: "Bucket fill", key: "B", tool: "bucket" },
  { id: "lasso", icon: "lasso", label: "Lasso selection", tool: "lasso" },
];

export const GENERATE_ITEMS: readonly OverflowItem[] = [
  { id: "text-to-diagram", icon: "diagram", label: "Text to diagram" },
  { id: "mermaid", icon: "mermaid", label: "Mermaid to Excalidraw" },
  { id: "wireframe", icon: "wireframe", label: "Wireframe to code" },
];

export const OVERFLOW_TOOLS: ReadonlySet<Tool> = new Set(OVERFLOW_ITEMS.flatMap((i) => (i.tool ? [i.tool] : [])));

interface OverflowMenuProps {
  readonly tool: Tool;
  readonly onAction: (action: OverflowAction) => void;
  readonly onClose: () => void;
}

function MenuRow({ item, tool, onPick }: { readonly item: OverflowItem; readonly tool: Tool; readonly onPick: (a: OverflowAction) => void }): ReactElement {
  const checked = item.tool !== undefined && item.tool === tool;
  return (
    <button
      type="button"
      role={item.tool ? "menuitemradio" : "menuitem"}
      aria-checked={item.tool ? checked : undefined}
      data-action={item.id}
      data-active={checked || undefined}
      className="overflow-item"
      onPointerEnter={(e) => {
        // Direction-aware wash: sweep the hover fill in from whichever edge the pointer crossed.
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.dataset.enter = e.clientY - r.top < r.height / 2 ? "top" : "bottom";
      }}
      onClick={() => onPick(item.id)}
    >
      <Icon name={item.icon} size={16} />
      <span className="overflow-item__label">{item.label}</span>
      {item.key && <kbd className="overflow-item__kbd">{item.key}</kbd>}
    </button>
  );
}

/** ⋮ popover above the dock: insert / tool items, then the Generate section. Closes on pick, Escape, or outside press. */
export const OverflowMenu = memo(function OverflowMenu({ tool, onAction, onClose }: OverflowMenuProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent): void => {
      const el = e.target instanceof Element ? e.target : null;
      if (!ref.current?.contains(el) && !el?.closest("[data-overflow-toggle]")) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose]);

  const pick = (action: OverflowAction): void => {
    onClose();
    onAction(action);
  };

  return (
    <div ref={ref} className="overflow-menu" role="menu" aria-label="More tools" onPointerDown={(e) => e.stopPropagation()}>
      {OVERFLOW_ITEMS.map((item) => (
        <MenuRow key={item.id} item={item} tool={tool} onPick={pick} />
      ))}
      <div className="overflow-section" role="presentation">
        Generate
      </div>
      {GENERATE_ITEMS.map((item) => (
        <MenuRow key={item.id} item={item} tool={tool} onPick={pick} />
      ))}
    </div>
  );
});
