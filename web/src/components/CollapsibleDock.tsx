import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { PALETTES, type ConnectionStatus, type Palette, type Tool } from "../types";
import { Icon, IconButton, type IconName } from "./icons";
import { DEFAULT_PINS, loadPins, MAX_PINS, savePins, togglePin, type PinId } from "../engine/dockPins";
import { ALL_PINS, CORE_PINS, OverflowMenu, PIN_IDS, type OverflowAction, type PinSpec } from "./OverflowMenu";
import { runSpring, SPRINGS, type SpringState } from "../engine/spring";
import { prefersReducedMotion } from "./motion";

interface ToolSpec {
  readonly tool: Tool;
  readonly icon: IconName;
  readonly label: string;
  readonly key: string;
}

const SELECT_SPEC: ToolSpec = { tool: "select", icon: "select", label: "Select", key: "V" };
const toolSpecOf = (pin: PinSpec): ToolSpec | null => (pin.tool ? { tool: pin.tool, icon: pin.icon, label: pin.label, key: pin.key ?? "" } : null);
const TOOL_SPECS: readonly ToolSpec[] = [SELECT_SPEC, ...ALL_PINS.flatMap((p) => toolSpecOf(p) ?? [])];
/** Select, Pen, Arrow and Note never leave the dock. */
const CORE_TOOLS: readonly ToolSpec[] = [SELECT_SPEC, ...CORE_PINS.flatMap((p) => toolSpecOf(p) ?? [])];
const CORE_IDS: ReadonlySet<string> = new Set(CORE_PINS.map((p) => p.id));

/** Excalidraw number row; `9` opens Insert Image and is handled by the canvas. */
const NUMBER_TOOL_KEYS: readonly (readonly [string, Tool])[] = [
  ["1", "select"],
  ["2", "rect"],
  ["3", "diamond"],
  ["4", "oval"],
  ["5", "arrow"],
  ["6", "line"],
  ["7", "pen"],
  ["8", "text"],
  ["0", "erase"],
];

/** Single-key shortcuts for every tool, on the dock or not. */
export const TOOL_KEYS: ReadonlyMap<string, Tool> = new Map([
  ...TOOL_SPECS.filter((t) => t.key.length === 1).map((t) => [t.key.toLowerCase(), t.tool] as const),
  ...NUMBER_TOOL_KEYS,
]);

const PIN_BY_ID: ReadonlyMap<PinId, PinSpec> = new Map(ALL_PINS.map((p) => [p.id, p]));

const pinStorage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** `desk.dock.pins`: what the ⋮ menu added to the dock after the core tools. */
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

interface ToolButtonProps {
  readonly spec: ToolSpec;
  readonly active: boolean;
  /** Tool lock (Q) is on and this is the tool it holds. */
  readonly locked: boolean;
  readonly instant: boolean;
  readonly onTool: (t: Tool) => void;
  readonly tip: ReturnType<typeof useTooltipGroup>;
}

const LockBadge = (): ReactElement => (
  <span className="dock-lock" aria-hidden="true">
    <Icon name="lock" size={10} />
  </span>
);

/** Excalidraw-style key hint in the button's corner; only single-key shortcuts get one, and the lock badge replaces it. */
const KeyHint = ({ shortcut }: { readonly shortcut: string }): ReactElement | null =>
  shortcut.length === 1 ? (
    <span className="dock-key" aria-hidden="true">
      {shortcut}
    </span>
  ) : null;

const ToolButton = memo(function ToolButton({ spec, active, locked, instant, onTool, tip }: ToolButtonProps): ReactElement {
  const showTip = tip.active?.id === spec.tool ? tip.active : null;
  return (
    <span className="dock-slot" data-dock-tool={spec.tool} data-locked={locked || undefined}>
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
        onTooltipEnter={() => (locked ? tip.enter(spec.tool, `${spec.label} · locked`, "Q unlocks") : tip.enter(spec.tool, spec.label, spec.key))}
        onTooltipLeave={() => tip.leave(spec.tool)}
      />
      {locked ? <LockBadge /> : <KeyHint shortcut={spec.key} />}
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

interface Glide {
  target: number;
  state: SpringState;
  cancel: (() => void) | null;
}

/**
 * Glides the active-tool pill to the armed tool's slot on a spring. A retarget mid-glide (tapping through tools, or a
 * pin shifting the bar) starts from the pill's live position and velocity, so it never snaps or restarts. The first
 * placement, keyboard switches (`instant`), and reduced motion jump straight there.
 */
function useToolGlide(dockRef: RefObject<HTMLDivElement | null>, pillRef: RefObject<HTMLSpanElement | null>, tool: Tool, instant: boolean): void {
  const glideRef = useRef<Glide | null>(null);
  useEffect(() => () => glideRef.current?.cancel?.(), []);
  useLayoutEffect(() => {
    const pill = pillRef.current;
    const slot = dockRef.current?.querySelector<HTMLElement>(`[data-dock-tool="${tool}"]`);
    if (!pill) return;
    pill.hidden = !slot;
    const target = slot?.offsetLeft;
    const glide = glideRef.current;
    if (target === undefined || target === glide?.target) return;
    glide?.cancel?.();
    const place = (state: SpringState): void => {
      pill.style.transform = `translate3d(${state.position}px, 0, 0)`;
      if (glideRef.current) glideRef.current.state = state;
    };
    const at: SpringState = { position: target, velocity: 0 };
    if (!glide || instant || prefersReducedMotion()) {
      glideRef.current = { target, state: at, cancel: null };
      place(at);
      return;
    }
    glideRef.current = { target, state: glide.state, cancel: null };
    glideRef.current.cancel = runSpring(glide.state, target, SPRINGS.snappy, place);
  });
}

interface CollapsibleDockProps {
  readonly tool: Tool;
  readonly onTool: (t: Tool) => void;
  readonly locked: boolean;
  readonly onToggleLock: () => void;
  readonly onAction: (a: OverflowAction) => void;
  readonly instant?: boolean;
  /** Quiet mono pill above the dock while transforming, armed with a special tool, or inside a card mode; hidden at rest. */
  readonly hint?: string | null;
  /** The ⋮ menu is one of the board's above-dock popovers, so the board owns whether it is open. */
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
}

/**
 * One calm bar: the core tools, whatever the human pinned, the armed tool when it is neither, then ⋮ and tuck.
 * Tool lock (Q) shows as a badge on the tool it holds.
 */
export const CollapsibleDock = memo(function CollapsibleDock({ tool, onTool, locked, onToggleLock, onAction, instant = false, hint = null, menuOpen, onMenuOpenChange }: CollapsibleDockProps): ReactElement {
  const [tucked, setTucked] = useState(false);
  const [menuRight, setMenuRight] = useState(0);
  const anchorRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const moreRef = useRef<HTMLSpanElement>(null);
  const closeMenu = useCallback(() => onMenuOpenChange(false), [onMenuOpenChange]);
  const tip = useTooltipGroup();
  const { pins, toggle: togglePinned, reset: resetPins } = useDockPins();
  const extras = pins.flatMap((id) => (CORE_IDS.has(id) ? [] : (PIN_BY_ID.get(id) ?? [])));
  const current = TOOL_SPECS.find((s) => s.tool === tool) ?? SELECT_SPEC;
  const onBar = CORE_TOOLS.some((s) => s.tool === tool) || extras.some((p) => p.tool === tool);
  // Whatever is armed but not on the bar shows in its own slot, so the armed tool is always visible.
  const armed = onBar ? null : current;
  const onPick = useCallback((spec: PinSpec) => (spec.tool ? onTool(spec.tool) : onAction(spec.id as OverflowAction)), [onAction, onTool]);
  useToolGlide(dockRef, pillRef, tool, instant);

  // The dock grows and shrinks as tools are pinned, so the menu re-anchors to ⋮ on every commit while open.
  useLayoutEffect(() => {
    const anchor = anchorRef.current?.getBoundingClientRect();
    const more = moreRef.current?.getBoundingClientRect();
    if (!menuOpen || !anchor || !more) return;
    const next = Math.round(anchor.right - more.right);
    setMenuRight((prev) => (prev === next ? prev : next));
  });

  return (
    <div ref={anchorRef} className="dock-anchor" data-instant={instant || undefined}>
      <div ref={dockRef} className={`dock${tucked ? " dock--hidden" : ""}`} role="toolbar" aria-label="Tools" aria-hidden={tucked || undefined} inert={tucked}>
        <span ref={pillRef} className="dock-indicator" data-tone={tool === "pen" ? "pen" : undefined} aria-hidden="true" />
        {CORE_TOOLS.map((spec) => (
          <ToolButton key={spec.tool} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />
        ))}
        {extras.map((pin) => {
          const spec = toolSpecOf(pin);
          if (!spec) return <ActionButton key={pin.id} spec={pin} onAction={onAction} tip={tip} />;
          return <ToolButton key={pin.id} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />;
        })}
        {armed && (
          <span className="dock-slot dock-slot--armed" data-armed-tool={armed.tool} data-dock-tool={armed.tool} data-locked={locked || undefined}>
            <IconButton
              icon={armed.icon}
              label={`${armed.label} armed`}
              active
              instant={instant}
              suppressTitle
              onClick={() => {
                tip.dismiss();
                onMenuOpenChange(true);
              }}
              onTooltipEnter={() => (locked ? tip.enter("armed", `${armed.label} · locked`, "Q unlocks") : tip.enter("armed", armed.label, armed.key || undefined))}
              onTooltipLeave={() => tip.leave("armed")}
            />
            {locked ? <LockBadge /> : <KeyHint shortcut={armed.key} />}
            <TooltipBubble item={tip.active?.id === "armed" ? tip.active : null} />
          </span>
        )}
        <span className="dock-rule" aria-hidden="true" />
        <span ref={moreRef} className="dock-slot" data-overflow-toggle="">
          <IconButton
            icon="more"
            label="All tools"
            active={menuOpen}
            instant={instant}
            suppressTitle
            onClick={() => {
              tip.dismiss();
              onMenuOpenChange(!menuOpen);
            }}
            onTooltipEnter={() => tip.enter("overflow", "All tools")}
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
              onMenuOpenChange(false);
              setTucked(true);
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
          customized={extras.length > 0}
          locked={locked}
          right={menuRight}
          onPick={onPick}
          onTogglePin={togglePinned}
          onToggleLock={onToggleLock}
          onReset={resetPins}
          onClose={closeMenu}
        />
      )}
      {hint && !tucked && (
        <span key={hint} className="dock-hint" role="status">
          {hint}
        </span>
      )}

      <div className={`dock dock--tucked${tucked ? "" : " dock--hidden"}`} role="toolbar" aria-label="Tools (tucked)" aria-hidden={!tucked || undefined} inert={!tucked}>
        <span className="dock-slot" data-locked={locked || undefined}>
          <button
            type="button"
            className="dock-pill"
            aria-label="Show tools"
            tabIndex={tucked ? 0 : -1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              tip.dismiss();
              setTucked(false);
              // A keyboard untuck (no pointer detail) lands on Select instead of dropping focus to the page.
              if (e.detail === 0) requestAnimationFrame(() => dockRef.current?.querySelector("button")?.focus());
            }}
            onPointerEnter={() => tip.enter("untuck", "Show tools")}
            onPointerLeave={() => tip.leave("untuck")}
            onFocus={() => tip.enter("untuck", "Show tools")}
            onBlur={() => tip.leave("untuck")}
          >
            <Icon name={current.icon} size={16} />
            {locked && <Icon name="lock" size={10} />}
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
      <span className="dock-slot" data-zoom-step="">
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
      <span className="dock-slot" data-zoom-step="">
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

export const PALETTE_LABELS: Record<Palette, string> = { light: "Light", peach: "Cream Peach", black: "Pure Black", night: "Night Indigo" };
const STATUS_LABELS: Record<ConnectionStatus, string> = {
  live: "Live — synced with Draugh",
  connecting: "Connecting to Draugh…",
  reconnecting: "Reconnecting to Draugh…",
  offline: "Offline — local sample board",
};
const STATUS_WORDS: Record<ConnectionStatus, string> = { live: "Live", connecting: "Connecting", reconnecting: "Retrying", offline: "Offline" };

export const PaletteSwitcher = memo(function PaletteSwitcher({
  palette,
  onPalette,
  status,
}: {
  palette: Palette;
  onPalette: (p: Palette) => void;
  status: ConnectionStatus;
}): ReactElement {
  const tip = useTooltipGroup();
  return (
    <div className="palette-switcher" data-toolbar-avoid="">
      <div className="palette-dots" role="radiogroup" aria-label="Surface palette">
        {PALETTES.map((p) => (
          <span key={p} className="dock-slot">
            <button
              type="button"
              role="radio"
              aria-checked={palette === p}
              className={`palette-dot palette-dot--${p}`}
              aria-label={PALETTE_LABELS[p]}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                tip.dismiss();
                onPalette(p);
              }}
              onPointerEnter={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
              onPointerLeave={() => tip.leave(`pal-${p}`)}
              onFocus={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
              onBlur={() => tip.leave(`pal-${p}`)}
            />
            <TooltipBubble item={tip.active?.id === `pal-${p}` ? tip.active : null} />
          </span>
        ))}
      </div>
      <span className="dock-rule" aria-hidden="true" />
      <span className="status" data-status={status} title={STATUS_LABELS[status]} role="status" aria-label={STATUS_LABELS[status]}>
        <span className={`status-dot status-dot--${status}`} />
        {STATUS_WORDS[status]}
      </span>
    </div>
  );
});
