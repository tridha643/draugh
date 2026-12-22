import { bringToFront } from "./interaction";
import { nudgeSelection } from "./rigging";
import { boundsIntersect, rotatedShapeBounds, selectionBounds } from "./riggingGeometry";
import { resolveBoardInk, type CardAnchorLayout } from "./sectionAnchor";
import { isLineInk, resolveBindings } from "./snap";
import { editableInk, boundsEnclose, boundsIntersection, isItemLocked, parentState } from "./structure";
import type { Board, CanvasFrame } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";

export function shortcutFrames(frames: readonly CanvasFrame[]): CanvasFrame[] {
  return frames.filter((frame) => frame.name.trim() && !isItemLocked(frames, frame));
}

// Try the top of the frame and the first row below each obstacle, sliding right on collision.
function freeSlot(area: Bounds, item: Bounds, occupied: Bounds[]): Point | null {
  occupied.sort((a, b) => a.x - b.x);
  for (const gap of [24, 0]) {
    const rows = new Set([area.y, ...occupied.map((box) => box.y + box.h)]);
    for (const row of [...rows].sort((a, b) => a - b)) {
      const y = row + gap;
      if (y + item.h > area.y + area.h) break;
      let x = area.x + gap;
      for (const box of occupied) {
        if (box.x >= x + item.w + gap) break;
        if (box.y + box.h + gap <= y || box.y >= y + item.h + gap) continue;
        x = Math.max(x, box.x + box.w + gap);
      }
      if (x + item.w <= area.x + area.w) return { x, y };
    }
  }
  return null;
}

export function moveToFrame(
  board: Board,
  frameId: string,
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
  layouts: ReadonlyMap<string, CardAnchorLayout>,
): { board: Board; message: string } {
  const frame = shortcutFrames(board.frames).find((f) => f.id === frameId);
  const cards = board.cards.filter((card) => cardIds.has(card.id));
  const visual = resolveBoardInk(board.ink, board.cards, layouts, board.frames).ink;
  const selected = visual.filter((shape) => inkIds.has(shape.id));
  const bounds = selectionBounds(cards, selected);
  if (
    !frame ||
    !bounds ||
    cards.length !== cardIds.size ||
    selected.length !== inkIds.size ||
    editableInk(board, inkIds).size !== inkIds.size
  ) {
    return { board, message: "Frame or selection changed. Try again." };
  }

  if (!cards.length && selected.every((shape) => isLineInk(shape) && shape.startBinding && shape.endBinding)) {
    return { board, message: "Select a connected card or shape to move this connector." };
  }

  const clip = parentState(board.frames, frame).clip;
  const area = clip ? boundsIntersection(frame, clip) : frame;
  const carried = new Set(inkIds);
  for (const shape of board.ink) {
    if (shape.cardId && cardIds.has(shape.cardId)) carried.add(shape.id);
  }
  const occupied = [
    ...board.cards.filter((card) => !cardIds.has(card.id)).map((card) => card.frame),
    ...visual.filter((s) => !carried.has(s.id) && !isLineInk(s)).map(rotatedShapeBounds),
    ...board.frames.filter((f) => f.parentId === frame.id),
  ].filter((box) => boundsIntersect(area, box));
  const slot = area.w > 0 && area.h > 0 ? freeSlot(area, bounds, occupied) : null;
  if (!slot) return { board, message: `No room in ${frame.name}. Enlarge the frame or move fewer items.` };

  // A shape leaving its host starts at its displayed (possibly scrolled) position.
  const ink = !inkIds.size ? board.ink : board.ink.map((shape, index) => {
    if (!inkIds.has(shape.id) || (shape.cardId && cardIds.has(shape.cardId))) return shape;
    const { cardId, sectionAnchor, ...free } = visual[index]!;
    return { ...free, parentId: frame.id };
  });
  const moved = nudgeSelection(
    bringToFront(board, cardIds).cards,
    ink,
    cardIds,
    carried,
    slot.x - bounds.x,
    slot.y - bounds.y,
  );
  // Keep both ends glued, including connections back to the source. Don't clip cross-frame arrows.
  const next = resolveBindings({ ...board, cards: moved.cards, ink: moved.shapes });
  if (next.ink === board.ink) return { board: next, message: `Moved to ${frame.name}` };
  const connected = next.ink.map((shape, index) => {
    if (!shape.parentId || shape === board.ink[index] || !isLineInk(shape)) return shape;
    const clip = parentState(board.frames, shape).clip;
    return clip && !boundsEnclose(clip, rotatedShapeBounds(shape)) ? { ...shape, parentId: undefined } : shape;
  });
  return { board: { ...next, ink: connected }, message: `Moved to ${frame.name}` };
}
