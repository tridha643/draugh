import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { type ConnectionStatus, type Tool } from "../types";
import { PALETTES, type Palette } from "../../../src/domain/board-values";
import { Icon, IconButton } from "./icons";
import type { IconName } from "../engine/iconPaths";
import { ALL_PINS, CORE_PINS, DEFAULT_PINS, loadPins, MAX_PINS, PIN_IDS, savePins, togglePin, type OverflowAction, type PinId, type PinSpec } from "../engine/dockPins";
import { shortcutLabel } from "../hooks/canvasHelpers";
import { runSpring, SPRINGS, type SpringState } from "../engine/spring";
import { prefersReducedMotion } from "./motion";
import { TooltipBubble, useTooltipGroup, type TooltipGroup } from "./Tooltip";

const loadOverflowMenu = () => import("./OverflowMenu").then((m) => ({ default: m.OverflowMenu }));
const OverflowMenu = lazy(loadOverflowMenu);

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

interface ToolButtonProps {
  readonly spec: ToolSpec;
  readonly active: boolean;
  /** Tool lock (Q) is on and this is the tool it holds. */
  readonly locked: boolean;
  readonly instant: boolean;
  readonly onTool: (t: Tool) => void;
  readonly tip: TooltipGroup;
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
  return (
    <span className="dock-slot" data-dock-tool={spec.tool} data-locked={locked || undefined}>
      <IconButton
        icon={spec.icon}
        label={`${spec.label} (${shortcutLabel(spec.key)})`}
        active={active}
        instant={instant}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onTool(spec.tool);
        }}
        onTooltipEnter={() => (locked ? tip.enter(spec.tool, `${spec.label} · locked`, "Q unlocks") : tip.enter(spec.tool, spec.label, shortcutLabel(spec.key)))}
        onTooltipLeave={() => tip.leave(spec.tool)}
      />
      {locked ? <LockBadge /> : <KeyHint shortcut={spec.key} />}
      <TooltipBubble id={spec.tool} />
    </span>
  );
});

/** Pinned one-shot action (insert image, embed, generate) on the hotpath. */
const ActionButton = memo(function ActionButton({ spec, onAction, tip }: { readonly spec: PinSpec; readonly onAction: (a: OverflowAction) => void; readonly tip: TooltipGroup }): ReactElement {
  return (
    <span className="dock-slot" data-pinned-action={spec.id}>
      <IconButton
        icon={spec.icon}
        label={spec.key ? `${spec.label} (${shortcutLabel(spec.key)})` : spec.label}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onAction(spec.id as OverflowAction);
        }}
        onTooltipEnter={() => tip.enter(spec.id, spec.label, spec.key && shortcutLabel(spec.key))}
        onTooltipLeave={() => tip.leave(spec.id)}
      />
      <TooltipBubble id={spec.id} />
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
function useToolGlide(dockRef: RefObject<HTMLDivElement | null>, pillRef: RefObject<HTMLSpanElement | null>, tool: Tool, instant: boolean, layoutKey: string): void {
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
  }, [dockRef, pillRef, tool, instant, layoutKey]);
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
  const extras = useMemo(() => pins.flatMap((id) => (CORE_IDS.has(id) ? [] : (PIN_BY_ID.get(id) ?? []))), [pins]);
  const current = TOOL_SPECS.find((s) => s.tool === tool) ?? SELECT_SPEC;
  const onBar = CORE_TOOLS.some((s) => s.tool === tool) || extras.some((p) => p.tool === tool);
  // Whatever is armed but not on the bar shows in its own slot, so the armed tool is always visible.
  const armed = onBar ? null : current;
  const layoutKey = `${pins.join(",")}|${armed?.tool ?? ""}|${+tucked}`;
  const onPick = useCallback((spec: PinSpec) => (spec.tool ? onTool(spec.tool) : onAction(spec.id as OverflowAction)), [onAction, onTool]);
  useToolGlide(dockRef, pillRef, tool, instant, layoutKey);

  // The dock grows and shrinks as tools are pinned, so the menu re-anchors to ⋮ only while open and its bar layout changes.
  useLayoutEffect(() => {
    if (!menuOpen || tucked) return;
    const anchor = anchorRef.current?.getBoundingClientRect();
    const more = moreRef.current?.getBoundingClientRect();
    if (!anchor || !more) return;
    const next = Math.round(anchor.right - more.right);
    setMenuRight((prev) => (prev === next ? prev : next));
  }, [menuOpen, tucked, layoutKey]);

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
              onTooltipEnter={() => (locked ? tip.enter("armed", `${armed.label} · locked`, "Q unlocks") : tip.enter("armed", armed.label, shortcutLabel(armed.key) || undefined))}
              onTooltipLeave={() => tip.leave("armed")}
            />
            {locked ? <LockBadge /> : <KeyHint shortcut={armed.key} />}
            <TooltipBubble id="armed" />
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
            onTooltipEnter={() => {
              void loadOverflowMenu();
              tip.enter("overflow", "All tools");
            }}
            onTooltipLeave={() => tip.leave("overflow")}
          />
          {!menuOpen && <TooltipBubble id="overflow" />}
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
          <TooltipBubble id="tuck" />
        </span>
      </div>

      {menuOpen && !tucked && (
        <Suspense fallback={null}>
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
        </Suspense>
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
          <TooltipBubble id="untuck" />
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
          label={`Zoom out (${shortcutLabel("⌘−")})`}
          suppressTitle
          onClick={p.onZoomOut}
          onTooltipEnter={() => tip.enter("zoom-out", "Zoom out", shortcutLabel("⌘−"))}
          onTooltipLeave={() => tip.leave("zoom-out")}
        />
        <TooltipBubble id="zoom-out" />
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
          onPointerEnter={() => tip.enter("zoom-reset", "Reset zoom", shortcutLabel("⌘0"))}
          onPointerLeave={() => tip.leave("zoom-reset")}
          onFocus={() => tip.enter("zoom-reset", "Reset zoom", shortcutLabel("⌘0"))}
          onBlur={() => tip.leave("zoom-reset")}
        >
          {p.zoom}
        </button>
        <TooltipBubble id="zoom-reset" />
      </span>
      <span className="dock-slot" data-zoom-step="">
        <IconButton
          icon="plus"
          label={`Zoom in (${shortcutLabel("⌘=")})`}
          suppressTitle
          onClick={p.onZoomIn}
          onTooltipEnter={() => tip.enter("zoom-in", "Zoom in", shortcutLabel("⌘+"))}
          onTooltipLeave={() => tip.leave("zoom-in")}
        />
        <TooltipBubble id="zoom-in" />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="fit"
          label={`Fit board (${shortcutLabel("⇧1")})`}
          suppressTitle
          onClick={p.onFit}
          onTooltipEnter={() => tip.enter("fit", "Fit board", shortcutLabel("⇧1"))}
          onTooltipLeave={() => tip.leave("fit")}
        />
        <TooltipBubble id="fit" />
      </span>
      <span className="dock-rule" aria-hidden="true" />
      <span className="dock-slot">
        <IconButton
          icon="undo"
          label={`Undo (${shortcutLabel("⌘Z")})`}
          instant={p.instant}
          suppressTitle
          onClick={p.onUndo}
          disabled={!p.canUndo}
          onTooltipEnter={() => tip.enter("undo", "Undo", shortcutLabel("⌘Z"))}
          onTooltipLeave={() => tip.leave("undo")}
        />
        <TooltipBubble id="undo" />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="redo"
          label={`Redo (${shortcutLabel("⌘⇧Z")})`}
          instant={p.instant}
          suppressTitle
          onClick={p.onRedo}
          disabled={!p.canRedo}
          onTooltipEnter={() => tip.enter("redo", "Redo", shortcutLabel("⌘⇧Z"))}
          onTooltipLeave={() => tip.leave("redo")}
        />
        <TooltipBubble id="redo" />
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
  denied: "No access — sign in with an account this server allows",
};
const STATUS_WORDS: Record<ConnectionStatus, string> = { live: "Live", connecting: "Connecting", reconnecting: "Retrying", offline: "Offline", denied: "No access" };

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
            <TooltipBubble id={`pal-${p}`} />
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
