import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import type { Tool } from "../types";
import { Icon, IconButton } from "./icons";
import { DEFAULT_PINS, loadPins, MAX_PINS, PIN_IDS, savePins, togglePin, type OverflowAction, type PinId, type PinSpec } from "../engine/dockPins";
import { shortcutLabel } from "../hooks/shortcutLabels";
import { runSpring, SPRINGS, type SpringState } from "../engine/spring";
import { prefersReducedMotion } from "./motion";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";
import { DockToolButton, DockActionButton, DockLockBadge, DockKeyHint } from "./DockButtons";
import { CORE_IDS, PIN_BY_ID, TOOL_SPECS, SELECT_SPEC, CORE_TOOLS, dockToolOf } from "./dockTools";

const loadOverflowMenu = () => import("./OverflowMenu").then((m) => ({ default: m.OverflowMenu }));
const OverflowMenu = lazy(loadOverflowMenu);

const pinStorage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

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

interface Glide {
  target: number;
  state: SpringState;
  cancel: (() => void) | null;
}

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
  readonly hint?: string | null;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
}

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
  const armed = onBar ? null : current;
  const layoutKey = `${pins.join(",")}|${armed?.tool ?? ""}|${+tucked}`;
  const onPick = useCallback((spec: PinSpec) => (spec.tool ? onTool(spec.tool) : onAction(spec.id as OverflowAction)), [onAction, onTool]);
  useToolGlide(dockRef, pillRef, tool, instant, layoutKey);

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
          <DockToolButton key={spec.tool} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />
        ))}
        {extras.map((pin) => {
          const spec = dockToolOf(pin);
          if (!spec) return <DockActionButton key={pin.id} spec={pin} onAction={onAction} tip={tip} />;
          return <DockToolButton key={pin.id} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />;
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
            {locked ? <DockLockBadge /> : <DockKeyHint shortcut={armed.key} />}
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
              const pressedByKeyboard = e.detail === 0;
              if (pressedByKeyboard) requestAnimationFrame(() => dockRef.current?.querySelector("button")?.focus());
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
