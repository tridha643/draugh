import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import type { Tool } from "../types";
import { Icon, IconButton } from "../primitives/icons";
import { DEFAULT_PINS, loadPins, MAX_PINS, PIN_IDS, savePins, togglePin, type OverflowAction, type PinId, type PinSpec } from "../engine/dockPins";
import { runSpring, SPRINGS, type SpringState } from "../engine/spring";
import { prefersReducedMotion } from "../engine/device";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";
import { DockTools } from "./DockTools";
import { CORE_IDS, PIN_BY_ID, TOOL_SPECS, SELECT_SPEC, CORE_TOOLS } from "../engine/dockTools";
import type { OverflowMenuProps } from "./OverflowMenu";
import { useIsPhone } from "./useIsPhone";

const loadOverflowMenu = () => import("./OverflowMenu").then((m) => ({ default: m.OverflowMenu }));
const OverflowMenu = lazy(loadOverflowMenu);
const PhoneTools = lazy(() => import("./PhoneTools").then((m) => ({ default: m.PhoneTools })));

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

function indicatorTarget(dock: HTMLElement | null, pill: HTMLElement, tool: Tool): number | undefined {
  const slot = dock?.querySelector<HTMLElement>(`[data-dock-tool="${tool}"]`);
  pill.hidden = !slot;
  return slot?.offsetLeft;
}

function useToolGlide(dockRef: RefObject<HTMLDivElement | null>, pillRef: RefObject<HTMLSpanElement | null>, tool: Tool, instant: boolean, layoutKey: string): void {
  const glideRef = useRef<Glide | null>(null);
  useEffect(() => () => glideRef.current?.cancel?.(), []);
  useLayoutEffect(() => {
    const pill = pillRef.current;
    if (!pill) return;
    const target = indicatorTarget(dockRef.current, pill, tool);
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
  const isPhone = useIsPhone();
  const layoutKey = `${pins.join(",")}|${armed?.tool ?? ""}|${+tucked}|${+isPhone}`;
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

  const menu: OverflowMenuProps = {
    tool,
    pins,
    canPin: pins.length < MAX_PINS,
    customized: extras.length > 0,
    locked,
    right: menuRight,
    onPick,
    onTogglePin: togglePinned,
    onToggleLock,
    onReset: resetPins,
    onClose: closeMenu,
  };

  return (
    <div ref={anchorRef} className="dock-anchor" data-instant={instant || undefined}>
      <div ref={dockRef} className={`dock${tucked ? " dock--hidden" : ""}`} role="toolbar" aria-label="Tools" aria-hidden={tucked || undefined} inert={tucked}>
        <span ref={pillRef} className="dock-indicator" data-tone={tool === "pen" ? "pen" : undefined} aria-hidden="true" />
        {isPhone ? (
          <Suspense fallback={null}>
            <PhoneTools menu={menu} menuOpen={menuOpen && !tucked} hint={hint} extras={extras} instant={instant} anchorRef={anchorRef} moreRef={moreRef} tip={tip} onTool={onTool} onAction={onAction} onMenuOpenChange={onMenuOpenChange} />
          </Suspense>
        ) : (
          <>
            <DockTools tool={tool} extras={extras} armed={armed} locked={locked} instant={instant} tip={tip} onTool={onTool} onAction={onAction} onOpenMenu={() => onMenuOpenChange(true)} />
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
          </>
        )}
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

      {menuOpen && !tucked && !isPhone && (
        <Suspense fallback={null}>
          <OverflowMenu {...menu} />
        </Suspense>
      )}
      {hint && !tucked && !isPhone && (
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
