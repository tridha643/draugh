import type { Camera } from "../engine/camera";
import { hasScrollRoom, resolveWheelTarget, type WheelLockState } from "../engine/wheelTarget";
import { LOD_ZOOM } from "../primitives/ArtifactCard";
import { cardScrollState, scrollCard } from "../primitives/liveCardFrames";
import type { RootRect } from "./rootRect";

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

function scrollReader(reader: HTMLElement, deltaWorld: number): void {
  const maxScroll = reader.scrollHeight - reader.clientHeight;
  reader.scrollTop = Math.max(0, Math.min(maxScroll, reader.scrollTop + deltaWorld));
}

const cardUnderWheel = (event: WheelEvent): HTMLElement | null =>
  event.target instanceof Element ? event.target.closest<HTMLElement>(".card[data-card-id]") : null;

const readerIn = (cardEl: HTMLElement | null): HTMLElement | null =>
  cardEl?.querySelector<HTMLElement>(".card-body.x-post, .trace-card__scroll") ?? null;

// why: cards cover most of a Board, so only a card you picked may take the wheel from panning.
const isPicked = (cardEl: HTMLElement | null): boolean => cardEl?.matches("[data-selected], [data-engaged]") ?? false;

export function createCardWheel(
  cameraRef: React.RefObject<Camera>,
  rootRectRef: React.RefObject<RootRect>,
): (event: WheelEvent, metaKey?: boolean) => boolean {
  let wheelLock: WheelLockState = { target: null, at: 0 };

  return (event, metaKey = event.metaKey) => {
    const zoom = cameraRef.current.z;
    if (event.ctrlKey || metaKey || zoom < LOD_ZOOM) return false;
    const cardEl = cardUnderWheel(event);
    const cardId = cardEl?.dataset.cardId ?? null;
    const reader = readerIn(cardEl);
    const scrollable = isPicked(cardEl) && hasRoomAhead(reader, cardId, event.deltaY);
    const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
    const decision = resolveWheelTarget(wheelLock, event.timeStamp, { cardId, scrollable, vertical });
    wheelLock = decision.next;
    if (decision.target === "canvas") return false;
    if (event.deltaY === 0) return true;
    const deltaWorld = wheelDeltaPx(event.deltaY, event.deltaMode, rootRectRef.current.height) / zoom;
    if (reader) scrollReader(reader, deltaWorld);
    else scrollCard(decision.target, deltaWorld);
    return true;
  };
}
