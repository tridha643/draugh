import { memo, useEffect, useRef, type ReactElement } from "react";
import type { PinId } from "../engine/dockPins";
import type { Tool } from "../types";
import { Icon, type IconName } from "./icons";

export type OverflowAction = "image" | "frame" | "embed" | "autoshape" | "laser" | "bucket" | "lasso" | "text-to-diagram" | "mermaid" | "wireframe";

/** One pinnable ⋮ entry: a canvas tool (armed on pick) or a one-shot action. */
export interface PinSpec {
  readonly id: PinId;
  readonly icon: IconName;
  readonly label: string;
  readonly key?: string;
  /** Present for canvas tools: picking arms the tool and the row shows checked while it is active. */
  readonly tool?: Exclude<Tool, "select">;
}

export const TOOL_PINS: readonly PinSpec[] = [
  { id: "pen", icon: "pen", label: "Pen", key: "P", tool: "pen" },
  { id: "arrow", icon: "arrow", label: "Arrow", key: "A", tool: "arrow" },
  { id: "note", icon: "note", label: "Note", key: "N", tool: "note" },
  { id: "hand", icon: "hand", label: "Hand", key: "H", tool: "hand" },
  { id: "rect", icon: "rect", label: "Rect", key: "R", tool: "rect" },
  { id: "diamond", icon: "diamond", label: "Diamond", key: "D", tool: "diamond" },
  { id: "oval", icon: "oval", label: "Oval", key: "O", tool: "oval" },
  { id: "line", icon: "line", label: "Line", key: "L", tool: "line" },
  { id: "text", icon: "text", label: "Text", key: "T", tool: "text" },
  { id: "erase", icon: "erase", label: "Erase", key: "E", tool: "erase" },
  { id: "frame", icon: "frame", label: "Frame", key: "F", tool: "frame" },
  { id: "autoshape", icon: "autoshape", label: "Draw to shape", key: "⇧X", tool: "autoshape" },
  { id: "laser", icon: "laser", label: "Laser", key: "K", tool: "laser" },
  { id: "bucket", icon: "bucket", label: "Bucket fill", key: "B", tool: "bucket" },
  { id: "lasso", icon: "lasso", label: "Lasso", tool: "lasso" },
];

export const INSERT_PINS: readonly PinSpec[] = [
  { id: "image", icon: "image", label: "Insert image", key: "9" },
  { id: "embed", icon: "embed", label: "Web Embed" },
];

export const GENERATE_PINS: readonly PinSpec[] = [
  { id: "text-to-diagram", icon: "diagram", label: "Text to diagram" },
  { id: "mermaid", icon: "mermaid", label: "Mermaid" },
  { id: "wireframe", icon: "wireframe", label: "Wireframe to code" },
];

export const ALL_PINS: readonly PinSpec[] = [...TOOL_PINS, ...INSERT_PINS, ...GENERATE_PINS];
export const PIN_IDS: ReadonlySet<string> = new Set(ALL_PINS.map((p) => p.id));

/** Tools reachable only through ⋮ (no dock drawer slot); the collapsed dock shows them in the armed slot. */
export const OVERFLOW_TOOLS: ReadonlySet<Tool> = new Set(["frame", "autoshape", "laser", "bucket", "lasso"]);

interface OverflowMenuProps {
  readonly tool: Tool;
  readonly pins: readonly PinId[];
  readonly canPin: boolean;
  readonly customized: boolean;
  readonly onPick: (spec: PinSpec) => void;
  readonly onTogglePin: (id: PinId) => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}

interface MenuRowProps {
  readonly spec: PinSpec;
  readonly tool: Tool;
  readonly pinned: boolean;
  readonly canPin: boolean;
  readonly onPick: (spec: PinSpec) => void;
  readonly onTogglePin: (id: PinId) => void;
}

function MenuRow({ spec, tool, pinned, canPin, onPick, onTogglePin }: MenuRowProps): ReactElement {
  const checked = spec.tool !== undefined && spec.tool === tool;
  const pinLabel = pinned ? "Remove from toolbar" : "Pin to toolbar";
  return (
    <div className="overflow-row" data-pinned={pinned || undefined}>
      <button
        type="button"
        role={spec.tool ? "menuitemradio" : "menuitem"}
        aria-checked={spec.tool ? checked : undefined}
        data-action={spec.id}
        data-active={checked || undefined}
        className="overflow-item"
        onPointerEnter={(e) => {
          // Direction-aware wash: sweep the hover fill in from whichever edge the pointer crossed.
          const r = e.currentTarget.getBoundingClientRect();
          e.currentTarget.dataset.enter = e.clientY - r.top < r.height / 2 ? "top" : "bottom";
        }}
        onClick={() => onPick(spec)}
      >
        <Icon name={spec.icon} size={16} />
        <span className="overflow-item__label">{spec.label}</span>
        {spec.key && <kbd className="overflow-item__kbd">{spec.key}</kbd>}
      </button>
      <button
        type="button"
        className="overflow-pin"
        data-pin-tool={spec.id}
        aria-pressed={pinned}
        aria-label={`${pinLabel}: ${spec.label}`}
        title={pinLabel}
        disabled={!pinned && !canPin}
        onClick={() => onTogglePin(spec.id)}
      >
        <Icon name={pinned ? "unpin" : "pin"} size={14} />
      </button>
    </div>
  );
}

/** ⋮ popover above the dock: every tool and action with a pin toggle, then Reset toolbar when customized. */
export const OverflowMenu = memo(function OverflowMenu({ tool, pins, canPin, customized, onPick, onTogglePin, onReset, onClose }: OverflowMenuProps): ReactElement {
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

  const pick = (spec: PinSpec): void => {
    onClose();
    onPick(spec);
  };
  const row = (spec: PinSpec): ReactElement => (
    <MenuRow key={spec.id} spec={spec} tool={tool} pinned={pins.includes(spec.id)} canPin={canPin} onPick={pick} onTogglePin={onTogglePin} />
  );

  return (
    <div ref={ref} className="overflow-menu" role="menu" aria-label="More tools" onPointerDown={(e) => e.stopPropagation()}>
      <div className="overflow-section" role="presentation">
        Tools
      </div>
      {TOOL_PINS.map(row)}
      <div className="overflow-section" role="presentation">
        Insert
      </div>
      {INSERT_PINS.map(row)}
      <div className="overflow-section" role="presentation">
        Generate
      </div>
      {GENERATE_PINS.map(row)}
      {customized && (
        <button type="button" className="overflow-reset" data-reset-toolbar="" onClick={onReset}>
          Reset toolbar
        </button>
      )}
    </div>
  );
});
