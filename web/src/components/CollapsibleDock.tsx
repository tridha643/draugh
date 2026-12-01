import { memo, useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { PALETTES, type ConnectionStatus, type Palette, type Point, type Tool } from "../types";
import { Icon, IconButton, type IconName } from "./icons";
import { DEFAULT_PINS, isCustomized, loadPins, MAX_PINS, savePins, togglePin, type PinId } from "../engine/dockPins";
import { ALL_PINS, OVERFLOW_TOOLS, OverflowMenu, PIN_IDS, type OverflowAction, type PinSpec } from "./OverflowMenu";

interface ToolSpec {
  readonly tool: Tool;
  readonly icon: IconName;
  readonly label: string;
  readonly key: string;
}

export const CORE_TOOLS: readonly ToolSpec[] = [
  { tool: "select", icon: "select", label: "Select", key: "V" },
  { tool: "pen", icon: "pen", label: "Pen", key: "P" },
  { tool: "arrow", icon: "arrow", label: "Arrow", key: "A" },
  { tool: "note", icon: "note", label: "Note", key: "N" },
];

export const SECONDARY_TOOLS: readonly ToolSpec[] = [
  { tool: "hand", icon: "hand", label: "Hand", key: "H" },
  { tool: "rect", icon: "rect", label: "Rectangle", key: "R" },
  { tool: "diamond", icon: "diamond", label: "Diamond", key: "D" },
  { tool: "oval", icon: "oval", label: "Oval", key: "O" },
  { tool: "line", icon: "line", label: "Line", key: "L" },
  { tool: "text", icon: "text", label: "Text", key: "T" },
  { tool: "erase", icon: "erase", label: "Erase", key: "E" },
];

/** Excalidraw number row; `9` opens Insert Image and is handled by the canvas. */
export const NUMBER_TOOL_KEYS: ReadonlyMap<string, Tool> = new Map([
  ["1", "select"],
  ["2", "rect"],
  ["3", "diamond"],
  ["4", "oval"],
  ["5", "arrow"],
  ["6", "line"],
  ["7", "pen"],
  ["8", "text"],
  ["0", "erase"],
]);

/** Single-key shortcuts, including overflow tools that have no dock button. */
export const TOOL_KEYS: ReadonlyMap<string, Tool> = new Map([
  ...[...CORE_TOOLS, ...SECONDARY_TOOLS].map((t) => [t.key.toLowerCase(), t.tool] as const),
  ["f", "frame"],
  ["k", "laser"],
  ["b", "bucket"],
  ...NUMBER_TOOL_KEYS,
]);

const OVERFLOW_SPECS: readonly ToolSpec[] = [
  { tool: "frame", icon: "frame", label: "Frame", key: "F" },
  { tool: "autoshape", icon: "autoshape", label: "Draw to shape", key: "⇧X" },
  { tool: "laser", icon: "laser", label: "Laser", key: "K" },
  { tool: "bucket", icon: "bucket", label: "Bucket fill", key: "B" },
  { tool: "lasso", icon: "lasso", label: "Lasso", key: "" },
];

const PIN_BY_ID: ReadonlyMap<PinId, PinSpec> = new Map(ALL_PINS.map((p) => [p.id, p]));
const SELECT_SPEC = CORE_TOOLS[0] as ToolSpec;

const pinStorage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** `desk.dock.pins`: the hotpath after Select, customized from the ⋮ menu. */
function useDockPins() {
  const [pins, setPins] = useState<PinId[]>(() => loadPins(pinStorage(), PIN_IDS));
  const update = useCallback((next: PinId[]) => {
    setPins(next);
    savePins(pinStorage(), next);
  }, []);
  const toggle = useCallback((id: PinId) => update(togglePin(pins, id)), [pins, update]);
  const reset = useCallback(() => update([...DEFAULT_PINS]), [update]);
  return { pins, toggle, reset };
}

const TOOLTIP_DELAY_MS = 350;
const TOOLTIP_GRACE_MS = 300;

interface TooltipItem {
  readonly id: string;
  readonly text: string;
  readonly shortcut?: string;
  readonly instant: boolean;
}

/**
 * Shared hover-group tooltip state: initial hover waits ~350ms and animates in cleanly;
 * gliding to adjacent buttons while active (or within grace window) snaps instantaneously with data-instant.
 */
function useTooltipGroup() {
  const [active, setActive] = useState<TooltipItem | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warmRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const enter = useCallback(
    (id: string, text: string, shortcut?: string) => {
      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (graceTimerRef.current !== null) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      if (warmRef.current) {
        setActive({ id, text, shortcut, instant: true });
        return;
      }
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        warmRef.current = true;
        setActive({ id, text, shortcut, instant: false });
      }, TOOLTIP_DELAY_MS);
    },
    [],
  );

  const leave = useCallback((id?: string) => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    setActive((prev) => (id && prev && prev.id !== id ? prev : null));
    if (warmRef.current) {
      if (graceTimerRef.current !== null) clearTimeout(graceTimerRef.current);
      graceTimerRef.current = setTimeout(() => {
        graceTimerRef.current = null;
        warmRef.current = false;
      }, TOOLTIP_GRACE_MS);
    }
  }, []);

  const dismiss = useCallback(() => {
    clearTimers();
    warmRef.current = false;
    setActive(null);
  }, [clearTimers]);

  return { active, enter, leave, dismiss };
}

function TooltipBubble({ item }: { readonly item: TooltipItem | null }): ReactElement | null {
  if (!item) return null;
  return (
    <span className="dock-tooltip" role="tooltip" data-instant={item.instant || undefined}>
      <span>{item.text}</span>
      {item.shortcut && <kbd className="dock-tooltip__kbd">{item.shortcut}</kbd>}
    </span>
  );
}

type DockState = "collapsed" | "expanded" | "tucked";

interface ToolButtonProps {
  readonly spec: ToolSpec;
  readonly active: boolean;
  readonly instant: boolean;
  readonly onTool: (t: Tool) => void;
  readonly tip: ReturnType<typeof useTooltipGroup>;
}

const ToolButton = memo(function ToolButton({ spec, active, instant, onTool, tip }: ToolButtonProps): ReactElement {
  const showTip = tip.active?.id === spec.tool ? tip.active : null;
  return (
    <span className="dock-slot">
      <IconButton
        icon={spec.icon}
        label={`${spec.label} (${spec.key})`}
        active={active}
        instant={instant}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onTool(spec.tool);
        }}
        onTooltipEnter={() => tip.enter(spec.tool, spec.label, spec.key)}
        onTooltipLeave={() => tip.leave(spec.tool)}
      />
      <TooltipBubble item={showTip} />
    </span>
  );
});

/** Pinned one-shot action (insert image, embed, generate) on the hotpath. */
const ActionButton = memo(function ActionButton({ spec, onAction, tip }: { readonly spec: PinSpec; readonly onAction: (a: OverflowAction) => void; readonly tip: ReturnType<typeof useTooltipGroup> }): ReactElement {
  return (
    <span className="dock-slot" data-pinned-action={spec.id}>
      <IconButton
        icon={spec.icon}
        label={spec.key ? `${spec.label} (${spec.key})` : spec.label}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onAction(spec.id as OverflowAction);
        }}
        onTooltipEnter={() => tip.enter(spec.id, spec.label, spec.key)}
        onTooltipLeave={() => tip.leave(spec.id)}
      />
      <TooltipBubble item={tip.active?.id === spec.id ? tip.active : null} />
    </span>
  );
});

const toolSpecOf = (pin: PinSpec): ToolSpec | null => (pin.tool ? { tool: pin.tool, icon: pin.icon, label: pin.label, key: pin.key ?? "" } : null);

interface CollapsibleDockProps {
  readonly tool: Tool;
  readonly onTool: (t: Tool) => void;
  readonly locked: boolean;
  readonly onToggleLock: () => void;
  readonly onAction: (a: OverflowAction) => void;
  readonly instant?: boolean;
  /** Quiet mono hint under the dock while transforming or armed with a special tool; hidden at rest. */
  readonly hint?: string | null;
}

export const CollapsibleDock = memo(function CollapsibleDock({ tool, onTool, locked, onToggleLock, onAction, instant = false, hint = null }: CollapsibleDockProps): ReactElement {
  const [state, setState] = useState<DockState>(() => (SECONDARY_TOOLS.some((s) => s.tool === tool) ? "expanded" : "collapsed"));
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const tip = useTooltipGroup();
  const { pins, toggle: togglePinned, reset: resetPins } = useDockPins();
  const current = [...CORE_TOOLS, ...SECONDARY_TOOLS, ...OVERFLOW_SPECS].find((s) => s.tool === tool) ?? SELECT_SPEC;
  const expanded = state === "expanded";
  const tucked = state === "tucked";
  const overflowArmed = OVERFLOW_TOOLS.has(tool);
  const pinnedTools = new Set<Tool>(pins.flatMap((id) => PIN_BY_ID.get(id)?.tool ?? []));
  const drawerTools = SECONDARY_TOOLS.filter((s) => !pinnedTools.has(s.tool));
  const visible = tool === "select" || pinnedTools.has(tool) || (expanded && drawerTools.some((s) => s.tool === tool));
  // Whatever is armed but not on the bar shows in its own slot, so the armed tool is always visible.
  const armed = visible ? null : current;
  const onPick = useCallback((spec: PinSpec) => (spec.tool ? onTool(spec.tool) : onAction(spec.id as OverflowAction)), [onAction, onTool]);

  return (
    <div className="dock-anchor" data-instant={instant || undefined}>
      <div
        className={`dock${tucked ? " dock--hidden" : ""}`}
        role="toolbar"
        aria-label="Tools"
        aria-hidden={tucked || undefined}
        inert={tucked}
        data-expanded={expanded || undefined}
      >
        <ToolButton spec={SELECT_SPEC} active={tool === "select"} instant={instant} onTool={onTool} tip={tip} />
        {pins.map((id) => {
          const pin = PIN_BY_ID.get(id);
          const spec = pin && toolSpecOf(pin);
          if (spec) return <ToolButton key={id} spec={spec} active={tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />;
          return pin ? <ActionButton key={id} spec={pin} onAction={onAction} tip={tip} /> : null;
        })}
        {armed && (
          <span className="dock-slot dock-slot--armed" data-armed-tool={armed.tool}>
            <IconButton
              icon={armed.icon}
              label={`${armed.label} armed`}
              active
              instant={instant}
              suppressTitle
              onClick={() => {
                tip.dismiss();
                if (drawerTools.some((d) => d.tool === tool)) setState("expanded");
                else setMenuOpen(true);
              }}
              onTooltipEnter={() => tip.enter("armed", armed.label, armed.key || undefined)}
              onTooltipLeave={() => tip.leave("armed")}
            />
            <TooltipBubble item={tip.active?.id === "armed" ? tip.active : null} />
          </span>
        )}
        <span className="dock-rule" aria-hidden="true" />
        <div className="dock-secondary" data-open={expanded || undefined} aria-hidden={!expanded || undefined} inert={!expanded}>
          <div className="dock-secondary__inner">
            <span className="dock-slot">
              <IconButton
                icon={locked ? "lock" : "unlock"}
                label={locked ? "Unlock tool (Q)" : "Keep tool active (Q)"}
                active={locked}
                instant={instant}
                suppressTitle
                onClick={() => {
                  tip.dismiss();
                  onToggleLock();
                }}
                onTooltipEnter={() => tip.enter("lock", locked ? "Tool locked" : "Keep tool active", "Q")}
                onTooltipLeave={() => tip.leave("lock")}
              />
              <TooltipBubble item={tip.active?.id === "lock" ? tip.active : null} />
            </span>
            {drawerTools.map((spec) => (
              <ToolButton key={spec.tool} spec={spec} active={tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />
            ))}
          </div>
        </div>
        <span className="dock-slot">
          <IconButton
            icon={expanded ? "collapse" : "plus"}
            label={expanded ? "Fewer tools" : "More tools"}
            suppressTitle
            onClick={() => {
              tip.dismiss();
              setState(expanded ? "collapsed" : "expanded");
            }}
            onTooltipEnter={() => tip.enter("toggle-more", expanded ? "Fewer tools" : "More tools")}
            onTooltipLeave={() => tip.leave("toggle-more")}
          />
          <TooltipBubble item={tip.active?.id === "toggle-more" ? tip.active : null} />
        </span>
        <span className="dock-slot" data-overflow-toggle="">
          <IconButton
            icon="more"
            label="More Excalidraw tools"
            active={menuOpen || overflowArmed}
            instant={instant}
            suppressTitle
            onClick={() => {
              tip.dismiss();
              setMenuOpen((v) => !v);
            }}
            onTooltipEnter={() => tip.enter("overflow", "More tools")}
            onTooltipLeave={() => tip.leave("overflow")}
          />
          {!menuOpen && <TooltipBubble item={tip.active?.id === "overflow" ? tip.active : null} />}
        </span>
        <span className="dock-slot">
          <IconButton
            icon="tuck"
            label="Tuck dock away"
            suppressTitle
            onClick={() => {
              tip.dismiss();
              setState("tucked");
            }}
            onTooltipEnter={() => tip.enter("tuck", "Tuck dock")}
            onTooltipLeave={() => tip.leave("tuck")}
          />
          <TooltipBubble item={tip.active?.id === "tuck" ? tip.active : null} />
        </span>
      </div>

      {menuOpen && !tucked && (
        <OverflowMenu
          tool={tool}
          pins={pins}
          canPin={pins.length < MAX_PINS}
          customized={isCustomized(pins)}
          onPick={onPick}
          onTogglePin={togglePinned}
          onReset={resetPins}
          onClose={closeMenu}
        />
      )}
      {hint && !tucked && (
        <span key={hint} className="dock-hint" role="status">
          {hint}
        </span>
      )}

      <div
        className={`dock dock--tucked${tucked ? "" : " dock--hidden"}`}
        role="toolbar"
        aria-label="Tools (tucked)"
        aria-hidden={!tucked || undefined}
        inert={!tucked}
      >
        <span className="dock-slot">
          <button
            type="button"
            className="dock-pill"
            aria-label="Show tools"
            tabIndex={tucked ? 0 : -1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              tip.dismiss();
              setState("collapsed");
            }}
            onPointerEnter={() => tip.enter("untuck", "Show tools")}
            onPointerLeave={() => tip.leave("untuck")}
            onFocus={() => tip.enter("untuck", "Show tools")}
            onBlur={() => tip.leave("untuck")}
          >
            {current && <Icon name={current.icon} size={16} />}
            <Icon name="untuck" size={16} />
          </button>
          <TooltipBubble item={tip.active?.id === "untuck" ? tip.active : null} />
        </span>
      </div>
    </div>
  );
});

interface ViewControlsProps {
  readonly zoom: string;
  readonly zoomRef?: RefObject<HTMLButtonElement | null>;
  readonly instant?: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
  readonly onFit: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export const ViewControls = memo(function ViewControls(p: ViewControlsProps): ReactElement {
  const tip = useTooltipGroup();
  return (
    <div className="view-controls" role="toolbar" aria-label="View">
      <span className="dock-slot">
        <IconButton
          icon="minus"
          label="Zoom out (⌘−)"
          suppressTitle
          onClick={p.onZoomOut}
          onTooltipEnter={() => tip.enter("zoom-out", "Zoom out", "⌘−")}
          onTooltipLeave={() => tip.leave("zoom-out")}
        />
        <TooltipBubble item={tip.active?.id === "zoom-out" ? tip.active : null} />
      </span>
      <span className="dock-slot">
        <button
          ref={p.zoomRef}
          type="button"
          className="zoom-readout"
          aria-label={`Zoom ${p.zoom}, reset to 100%`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            tip.dismiss();
            p.onZoomReset();
          }}
          onPointerEnter={() => tip.enter("zoom-reset", "Reset zoom", "⌘0")}
          onPointerLeave={() => tip.leave("zoom-reset")}
          onFocus={() => tip.enter("zoom-reset", "Reset zoom", "⌘0")}
          onBlur={() => tip.leave("zoom-reset")}
        >
          {p.zoom}
        </button>
        <TooltipBubble item={tip.active?.id === "zoom-reset" ? tip.active : null} />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="plus"
          label="Zoom in (⌘=)"
          suppressTitle
          onClick={p.onZoomIn}
          onTooltipEnter={() => tip.enter("zoom-in", "Zoom in", "⌘+")}
          onTooltipLeave={() => tip.leave("zoom-in")}
        />
        <TooltipBubble item={tip.active?.id === "zoom-in" ? tip.active : null} />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="fit"
          label="Fit board (⇧1)"
          suppressTitle
          onClick={p.onFit}
          onTooltipEnter={() => tip.enter("fit", "Fit board", "⇧1")}
          onTooltipLeave={() => tip.leave("fit")}
        />
        <TooltipBubble item={tip.active?.id === "fit" ? tip.active : null} />
      </span>
      <span className="dock-rule" aria-hidden="true" />
      <span className="dock-slot">
        <IconButton
          icon="undo"
          label="Undo (⌘Z)"
          instant={p.instant}
          suppressTitle
          onClick={p.onUndo}
          disabled={!p.canUndo}
          onTooltipEnter={() => tip.enter("undo", "Undo", "⌘Z")}
          onTooltipLeave={() => tip.leave("undo")}
        />
        <TooltipBubble item={tip.active?.id === "undo" ? tip.active : null} />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="redo"
          label="Redo (⌘⇧Z)"
          instant={p.instant}
          suppressTitle
          onClick={p.onRedo}
          disabled={!p.canRedo}
          onTooltipEnter={() => tip.enter("redo", "Redo", "⌘⇧Z")}
          onTooltipLeave={() => tip.leave("redo")}
        />
        <TooltipBubble item={tip.active?.id === "redo" ? tip.active : null} />
      </span>
    </div>
  );
});

const PALETTE_LABELS: Record<Palette, string> = { light: "Light", peach: "Cream Peach", black: "Pure Black", night: "Night Indigo" };
const STATUS_LABELS: Record<ConnectionStatus, string> = { live: "Live — synced with Desk", connecting: "Connecting to Desk…", offline: "Offline — local sample board" };

export const PaletteSwitcher = memo(function PaletteSwitcher({
  palette,
  onPalette,
  status,
}: {
  palette: Palette;
  /** `origin` is the clicked dot's center in client pixels, for the palette transition wave. */
  onPalette: (p: Palette, origin?: Point) => void;
  status: ConnectionStatus;
}): ReactElement {
  const tip = useTooltipGroup();
  return (
    <div className="palette-switcher" data-toolbar-avoid="" role="radiogroup" aria-label="Surface palette">
      {PALETTES.map((p) => (
        <span key={p} className="dock-slot">
          <button
            type="button"
            role="radio"
            aria-checked={palette === p}
            className={`palette-dot palette-dot--${p}`}
            aria-label={PALETTE_LABELS[p]}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              tip.dismiss();
              const r = e.currentTarget.getBoundingClientRect();
              onPalette(p, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }}
            onPointerEnter={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
            onPointerLeave={() => tip.leave(`pal-${p}`)}
            onFocus={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
            onBlur={() => tip.leave(`pal-${p}`)}
          />
          <TooltipBubble item={tip.active?.id === `pal-${p}` ? tip.active : null} />
        </span>
      ))}
      <span className={`status-dot status-dot--${status}`} title={STATUS_LABELS[status]} role="status" aria-label={STATUS_LABELS[status]} />
    </div>
  );
});
