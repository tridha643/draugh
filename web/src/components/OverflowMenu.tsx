import { memo, useEffect, useRef, type CSSProperties, type ReactElement } from "react";
import { FILE_PINS, GENERATE_PINS, INSERT_PINS, TOOL_PINS, type PinId, type PinSpec } from "../engine/dockPins";
import type { Tool } from "../types";
import { Icon } from "./icons";
import { useOriginToward } from "./motion";
import { useRovingMenu } from "./useRovingMenu";

export { ALL_PINS, CORE_PINS, PIN_IDS, type OverflowAction, type PinSpec } from "../engine/dockPins";

const SECTIONS: readonly { readonly title: string; readonly pins: readonly PinSpec[] }[] = [
  { title: "Tools", pins: TOOL_PINS },
  { title: "Insert", pins: INSERT_PINS },
  { title: "Generate", pins: GENERATE_PINS },
  { title: "Canvas files", pins: FILE_PINS },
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
