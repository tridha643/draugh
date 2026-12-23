import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactElement, type RefObject } from "react";
import type { Bounds, Point } from "../../../src/domain/geo";
import { fitBounds, PHONE_FIT_PADDING, type Camera } from "../engine/camera";
import type { OrderedCard } from "../engine/cardOrder";
import { nearestCard } from "../engine/cardSwipe";
import { tickHaptic } from "../engine/haptics";
import { minimapTransform } from "../engine/minimap";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { withinTapSlop } from "../hooks/gestureTouch";
import type { CardSwipe, StartCardSwipe } from "../hooks/gestureTypes";
import type { CameraController } from "../hooks/useCameraController";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Board, Card } from "../types";
import { Presence } from "./motion";
import { MapButton } from "./PhoneMapButton";
import { aimUnder, MapPanel, MapPeek, type MapAim } from "./PhoneMapPanel";
import { useBoardSwipe } from "./useBoardSwipe";

const HOLD_MS = 280;
const CLICK_AFTER_SLIDE_MS = 400;
const MAP_PAD = 12;
const MAP_MAX = { w: 400, h: 300 };
const MAP_CHROME_H = 230;
const ROOM_ABOVE_PX = 140;
const CLOSE_UP_RATIO = 0.7;
const EMPTY: Bounds = { x: 0, y: 0, w: 1, h: 1 };

interface Press {
  readonly id: number;
  readonly start: Point;
  readonly onButton: boolean;
  timer?: ReturnType<typeof setTimeout>;
  canSwipe: boolean;
  held: boolean;
  moved: boolean;
  aim: MapAim;
  swipe: CardSwipe | null;
}

interface PhoneMapProps {
  readonly board: Board;
  readonly ordered: readonly OrderedCard[];
  readonly cam: CameraController;
  readonly selection: SelectionController;
  readonly swipeRef: RefObject<StartCardSwipe | null>;
}

export function PhoneMap({ board, ordered, cam, selection, swipeRef }: PhoneMapProps): ReactElement {
  const { cards } = board;
  const { viewport } = cam;
  const { peek, fit, startSwipe } = useBoardSwipe(board, cam, selection, swipeRef);
  const [cameFrom, setCameFrom] = useState<Camera | null>(null);
  const [aim, setAim] = useState<MapAim>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const ignoreClicksUntil = useRef(0);
  const lastPeek = useRef(peek);
  if (peek) lastPeek.current = peek;
  const isOpen = cameFrom !== null;
  const hasMap = cards.length > 1;

  const bounds = useMemo(() => unionBoundsOrNull(cards.map((card) => card.frame)) ?? EMPTY, [cards]);
  const mapW = Math.min(viewport.w - 20, MAP_MAX.w);
  const scale = Math.min((mapW - 2 * MAP_PAD) / bounds.w, Math.min(MAP_MAX.h, viewport.h - MAP_CHROME_H) / bounds.h);
  const mapH = bounds.h * scale + 2 * MAP_PAD;
  const layout = minimapTransform(bounds, { w: mapW, h: mapH }, MAP_PAD);
  const from = cameFrom ?? cam.camera;
  const nearest = nearestCard(cards, from, viewport);
  const here = nearest && from.z > fit(nearest).z * CLOSE_UP_RATIO ? nearest : null;
  const count = (card: Card): string => `${ordered.findIndex((item) => item.card.id === card.id) + 1}/${cards.length}`;

  const open = (): void => {
    if (!hasMap) return cam.fit();
    tickHaptic();
    setAim(null);
    setCameFrom(cam.flightBase());
  };
  const close = useCallback(() => setCameFrom(null), []);
  const pick = (target: MapAim): void => {
    close();
    if (target === "board") return cam.fit();
    if (!target) return;
    selection.clearAllSelections({ includeEngaged: true });
    cam.glideCamera(fit(target));
  };
  useEffect(close, [close, viewport]);
  useEffect(() => () => clearTimeout(press.current?.timer), []);

  const aimCamera = (target: MapAim): Camera | null => {
    const panel = panelRef.current?.getBoundingClientRect();
    if (!target || !panel) return cameFrom;
    if (target === "board") return fitBounds(bounds, viewport, PHONE_FIT_PADDING, 1, cam.chromeInsetsRef.current);
    const insets = cam.chromeInsetsRef.current;
    const hasRoomAbove = panel.top - (insets.top ?? 0) >= ROOM_ABOVE_PX;
    return fitBounds(target.frame, viewport, PHONE_FIT_PADDING, 1, { ...insets, ...(hasRoomAbove ? { bottom: viewport.h - panel.top } : { left: panel.right }) });
  };
  const aimAt = (current: Press, at: Point): void => {
    const target = panelRef.current && aimUnder(panelRef.current, cards, layout, at);
    if (target === current.aim) return;
    current.aim = target;
    setAim(target);
    if (target) tickHaptic();
    const camera = aimCamera(target);
    if (camera) cam.glideCamera(camera);
  };
  const onPointerDown = (event: PointerEvent): void => {
    event.stopPropagation();
    if (!event.isPrimary || !hasMap) return;
    clearTimeout(press.current?.timer);
    ignoreClicksUntil.current = 0;
    const onButton = !panelRef.current?.contains(event.target as Node);
    const next: Press = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, onButton, canSwipe: onButton && !isOpen, held: false, moved: false, aim: null, swipe: null };
    press.current = next;
    if (!next.canSwipe) return;
    next.timer = setTimeout(() => {
      next.canSwipe = false;
      next.held = true;
      open();
    }, HOLD_MS);
  };
  const onPointerMove = (event: PointerEvent): void => {
    const current = press.current;
    if (current?.id !== event.pointerId) return;
    event.stopPropagation();
    const at = { x: event.clientX, y: event.clientY };
    current.moved ||= !withinTapSlop(current.start, at);
    if (!current.moved) return;
    if (current.canSwipe && !current.swipe) {
      clearTimeout(current.timer);
      const heading = cam.flightBase();
      cam.stopCameraMotion();
      current.swipe = startSwipe(heading, current.start);
    }
    if (current.swipe) current.swipe.move(at, event.timeStamp);
    else aimAt(current, at);
  };
  const land = ({ aim: aimed, onButton }: Press, canLand: boolean): void => {
    if (aimed && canLand) return pick(aimed);
    setAim(null);
    if (aimed && cameFrom) cam.glideCamera(cameFrom);
    if (onButton) close();
  };
  const release = (event: PointerEvent, canLand: boolean): void => {
    const current = press.current;
    if (current?.id !== event.pointerId) return;
    event.stopPropagation();
    clearTimeout(current.timer);
    press.current = null;
    if (current.moved || current.held) ignoreClicksUntil.current = event.timeStamp + CLICK_AFTER_SLIDE_MS;
    if (current.swipe) current.swipe.end(canLand ? event.timeStamp : null);
    else if (current.moved || !canLand) land(current, canLand);
  };
  const onTap = (event: MouseEvent): void => {
    if (event.timeStamp < ignoreClicksUntil.current) return;
    if (isOpen) close();
    else open();
  };

  return (
    <span ref={rootRef} className="dock-slot phone-map" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={(event) => release(event, true)} onPointerCancel={(event) => release(event, false)} onContextMenu={(event) => event.preventDefault()}>
      <MapButton cards={cards} bounds={bounds} here={here} isOpen={isOpen} isHeld={isOpen || peek !== null} onTap={onTap} />
      <Presence show={isOpen}>
        {(leaving) => (
          <div ref={panelRef} className="phone-map__panel" role="dialog" aria-label="Board map" data-leaving={leaving || undefined} style={{ width: mapW }}>
            <MapPanel board={board} layout={layout} height={mapH} here={here} aim={aim} count={count} onPick={pick} rootRef={rootRef} onClose={close} />
          </div>
        )}
      </Presence>
      <Presence show={peek !== null}>{(leaving) => <MapPeek peek={peek ?? lastPeek.current} leaving={leaving} count={count} />}</Presence>
    </span>
  );
}
