import type { Camera } from "../engine/camera";
import { BOARD_WHEEL, createSwipeDetector, hasScrollRoom, heldWheelTarget, resolveWheelTarget, type WheelLockState } from "../engine/wheelTarget";
import type { WheelReading } from "../engine/wheelMomentum";
import { cardScrollState, scrollCard } from "../primitives/liveCardFrames";
import type { RootRect } from "./rootRect";

const LOD_ZOOM = 0.3;

function readScrollRoom(
  reader: HTMLElement | null,
  cardId: string | null,
): { readonly top: number; readonly max: number } | undefined {
  if (reader) return { top: reader.scrollTop, max: reader.scrollHeight - reader.clientHeight };
  if (cardId === null) return undefined;
  return cardScrollState(cardId);
}

function hasRoomAhead(reader: HTMLElement | null, cardId: string | null, deltaY: number): boolean {
  const room = readScrollRoom(reader, cardId);
  return room !== undefined && hasScrollRoom(room.top, room.max, deltaY);
}

function wheelDeltaPx(deltaY: number, deltaMode: number, viewportHeight: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * viewportHeight;
  return deltaY;
}

// why: Safari keeps only whole pixels in `scrollTop`, so a slow scroll would stand still without the part it dropped.
function scrollReader(reader: HTMLElement, deltaWorld: number): number {
  const maxScroll = reader.scrollHeight - reader.clientHeight;
  const wanted = Math.max(0, Math.min(maxScroll, reader.scrollTop + deltaWorld));
  reader.scrollTop = wanted;
  return wanted - reader.scrollTop;
}

const closestToWheel = (event: WheelEvent, selector: string): HTMLElement | null =>
  event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;

function readerUnderWheel(event: WheelEvent, cardEl: HTMLElement | null): HTMLElement | null {
  const detail = closestToWheel(event, ".trace-step__detail");
  if (hasRoomAhead(detail, null, event.deltaY)) return detail;
  return cardEl?.querySelector<HTMLElement>(".trace-card__scroll, .md-blocks") ?? null;
}

const cardIdOf = (cardEl: HTMLElement | null): string | null => cardEl?.dataset.cardId ?? null;

// why: cards cover most of a Board, so only a card you picked may take the wheel from panning.
function canTakeWheel(cardEl: HTMLElement | null, reader: HTMLElement | null, deltaY: number): boolean {
  const cardId = cardIdOf(cardEl);
  return cardEl?.matches("[data-selected], [data-engaged], [data-editing-md]") === true && hasRoomAhead(reader, cardId, deltaY);
}

const isZooming = (event: WheelEvent, tick: WheelReading): boolean => event.ctrlKey || (tick !== "ignored" && tick.metaKey);

export function createCardWheel(
  cameraRef: React.RefObject<Camera>,
  rootRectRef: React.RefObject<RootRect>,
): (event: WheelEvent, tick?: WheelReading) => boolean {
  const startsSwipe = createSwipeDetector();
  let wheelLock: WheelLockState = { target: null, at: 0 };
  let reader: HTMLElement | null = null;
  let unscrolled = 0;

  const scrollTarget = (cardId: string, deltaWorld: number): void => {
    if (reader) unscrolled = scrollReader(reader, unscrolled + deltaWorld);
    else scrollCard(cardId, deltaWorld);
  };

  return (event, tick = event) => {
    const zoom = cameraRef.current.z;
    if (isZooming(event, tick) || zoom < LOD_ZOOM) return false;
    if (startsSwipe(event)) wheelLock = { target: null, at: 0 };
    if (tick === "ignored") return true;
    const cardEl = closestToWheel(event, ".card[data-card-id]");
    const cardId = cardIdOf(cardEl);
    if (heldWheelTarget(wheelLock, event.timeStamp) !== cardId || !cardEl?.contains(reader)) {
      reader = readerUnderWheel(event, cardEl);
      unscrolled = 0;
    }
    const scrollable = canTakeWheel(cardEl, reader, event.deltaY);
    const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
    const decision = resolveWheelTarget(wheelLock, event.timeStamp, { cardId, scrollable, vertical });
    wheelLock = decision.next;
    if (decision.target === BOARD_WHEEL) return false;
    scrollTarget(decision.target, wheelDeltaPx(event.deltaY, event.deltaMode, rootRectRef.current.height) / zoom);
    return true;
  };
}
