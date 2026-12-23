import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { flickedTool, type FlickSlot } from "../engine/toolFlick";
import { tickHaptic } from "../engine/haptics";
import { withinTapSlop } from "../hooks/gestureTouch";
import type { Point } from "../../../src/domain/geo";

const HOLD_MS = 200;
const CLICK_AFTER_FLICK_MS = 400;

interface Press {
  readonly pointerId: number;
  readonly start: Point;
  readonly center: Point;
  readonly timer: ReturnType<typeof setTimeout>;
  moved: boolean;
}

const at = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });

export interface ToolFlick {
  readonly aimed: FlickSlot["tool"] | null;
}

export function useToolFlick(slots: readonly FlickSlot[] | null, onFlick: (tool: FlickSlot["tool"]) => void, onTap: () => void) {
  const [flick, setFlick] = useState<ToolFlick | null>(null);
  const press = useRef<Press | null>(null);
  const ignoreClicksUntil = useRef(0);
  const end = (): void => {
    clearTimeout(press.current?.timer);
    press.current = null;
    setFlick(null);
  };
  useEffect(() => () => clearTimeout(press.current?.timer), []);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    ignoreClicksUntil.current = 0;
    if (!slots || press.current || event.pointerType === "mouse" || !event.isPrimary) return;
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const timer = setTimeout(() => setFlick({ aimed: null }), HOLD_MS);
    press.current = { pointerId: event.pointerId, start: at(event), center: { x: left + width / 2, y: top + height / 2 }, timer, moved: false };
  };
  const onPointerMove = (event: PointerEvent): void => {
    const current = press.current;
    if (!slots || current?.pointerId !== event.pointerId) return;
    current.moved ||= !withinTapSlop(current.start, at(event));
    if (!current.moved) return;
    const aimed = flickedTool(slots, current.center, at(event));
    if (aimed && aimed !== flick?.aimed) tickHaptic();
    setFlick((shown) => (shown?.aimed === aimed ? shown : { aimed }));
  };
  const onPointerUp = (event: PointerEvent): void => {
    const current = press.current;
    if (!slots || current?.pointerId !== event.pointerId) return;
    const picked = current.moved ? flickedTool(slots, current.center, at(event)) : null;
    if (current.moved) ignoreClicksUntil.current = event.timeStamp + CLICK_AFTER_FLICK_MS;
    end();
    if (picked) onFlick(picked);
  };
  const onPointerCancel = (event: PointerEvent): void => {
    if (press.current?.pointerId === event.pointerId) end();
  };
  const onClick = (event: MouseEvent): void => {
    if (event.timeStamp >= ignoreClicksUntil.current) onTap();
  };
  return { flick, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture: onPointerCancel, onClick } };
}
