import { memo, useEffect, useRef, type CSSProperties, type ReactElement } from "react";
import type { PinId } from "../engine/dockPins";
import type { Tool } from "../types";
import { Icon, type IconName } from "./icons";
import { useOriginToward } from "./motion";
import { useRovingMenu } from "./useRovingMenu";

export type OverflowAction = "image" | "frame" | "embed" | "autoshape" | "laser" | "bucket" | "lasso" | "text-to-diagram" | "mermaid" | "wireframe" | "tidy-tree";

/** One dock entry: a canvas tool (armed on pick) or a one-shot action. */
export interface PinSpec {
  readonly id: PinId;
  readonly icon: IconName;
  readonly label: string;
  readonly key?: string;
  /** Present for canvas tools: picking arms the tool and the row shows checked while it is active. */
  readonly tool?: Exclude<Tool, "select">;
}

/** Always on the dock beside Select, so the ⋮ menu never repeats them. */
export const CORE_PINS: readonly PinSpec[] = [
  { id: "pen", icon: "pen", label: "Pen", key: "P", tool: "pen" },
  { id: "arrow", icon: "arrow", label: "Arrow", key: "A", tool: "arrow" },
  { id: "note", icon: "note", label: "Note", key: "N", tool: "note" },
];

const TOOL_PINS: readonly PinSpec[] = [
  { id: "hand", icon: "hand", label: "Hand", key: "H", tool: "hand" },
  { id: "rect", icon: "rect", label: "Rectangle", key: "R", tool: "rect" },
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

const INSERT_PINS: readonly PinSpec[] = [
  { id: "image", icon: "image", label: "Insert image", key: "9" },
  { id: "embed", icon: "embed", label: "Web embed" },
  { id: "tidy-tree", icon: "tree", label: "Tidy tree", key: "⇧L" },
];

const GENERATE_PINS: readonly PinSpec[] = [
  { id: "text-to-diagram", icon: "diagram", label: "Text to diagram" },
  { id: "mermaid", icon: "mermaid", label: "Mermaid" },
  { id: "wireframe", icon: "wireframe", label: "Wireframe to code" },
];

export const ALL_PINS: readonly PinSpec[] = [...CORE_PINS, ...TOOL_PINS, ...INSERT_PINS, ...GENERATE_PINS];
export const PIN_IDS: ReadonlySet<string> = new Set(ALL_PINS.map((p) => p.id));

const SECTIONS: readonly { readonly title: string; readonly pins: readonly PinSpec[] }[] = [
  { title: "Tools", pins: TOOL_PINS },
  { title: "Insert", pins: INSERT_PINS },
  { title: "Generate", pins: GENERATE_PINS },
];

interface OverflowMenuProps {
  readonly tool: Tool;
  readonly pins: readonly PinId[];
  readonly canPin: boolean;
  readonly customized: boolean;
  readonly locked: boolean;
  /** Distance in px from the dock anchor's right edge to the ⋮ button's, so the menu grows from its trigger. */
  readonly right: number;
  readonly onPick: (spec: PinSpec) => void;
  readonly onTogglePin: (id: PinId) => void;
  readonly onToggleLock: () => void;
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
        <Icon name="pin" size={14} filled={pinned} />
      </button>
    </div>
  );
}

/** ⋮ popover above the dock: every tool and action the dock does not already show, two per line, each with a pin toggle. */
export const OverflowMenu = memo(function OverflowMenu({ tool, pins, canPin, customized, locked, right, onPick, onTogglePin, onToggleLock, onReset, onClose }: OverflowMenuProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const onMenuKey = useRovingMenu(ref, '[role="menuitemradio"][aria-checked="true"]');
  useOriginToward(ref, "[data-overflow-toggle]", false, right);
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

  return (
    <div ref={ref} className="overflow-menu" role="menu" aria-label="All tools" style={{ "--menu-right": `${right}px` } as CSSProperties} onPointerDown={(e) => e.stopPropagation()} onKeyDown={onMenuKey}>
      {SECTIONS.map((section) => (
        <div key={section.title} className="overflow-group" role="group" aria-label={section.title}>
          <div className="overflow-section" role="presentation">
            {section.title}
          </div>
          <div className="overflow-grid">
            {section.pins.map((spec) => (
              <MenuRow key={spec.id} spec={spec} tool={tool} pinned={pins.includes(spec.id)} canPin={canPin} onPick={pick} onTogglePin={onTogglePin} />
            ))}
          </div>
        </div>
      ))}
      <div className="overflow-foot">
        <button type="button" role="menuitemcheckbox" aria-checked={locked} className="overflow-foot__btn" data-lock-toggle="" data-active={locked || undefined} onClick={onToggleLock}>
          <Icon name="lock" size={14} />
          <span>Keep tool active</span>
          <kbd className="overflow-item__kbd">Q</kbd>
        </button>
        {customized && (
          <button type="button" className="overflow-foot__btn" data-reset-toolbar="" onClick={onReset}>
            Reset toolbar
          </button>
        )}
      </div>
    </div>
  );
});
