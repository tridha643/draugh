import { sameCanvasFrame, sameCard, sameEdge, sameFrame, sameImage, sameInkShape, sameList, sameMark, samePrimitive, sameXPost } from "./boardEquality";
import { isObj, type Loose } from "./loose";
import { readString } from "./wireFields";
import {
  CARD_EVENTS,
  edgeWire,
  FRAME_EVENTS,
  MARK_EVENTS,
  markShapes,
  toCanvasFrame,
  toCard,
  toInkShape,
  toMark,
  type DeskEvent,
} from "./wireDecode";
import type { Board, Card, Edge, Mark } from "../types";

/**
 * Merge a freshly fetched server snapshot into local board state. Card stack order follows the server's integer
 * `zIndex`, active drags keep their local x/y, and `canvas: "local"` keeps this browser's ink and frames (an
 * unsaved or in-flight `PUT /v1/board/canvas`, or the echo of our own save) instead of the server's copy.
 * Unchanged cards, marks, edges, frames, ink shapes, and primitives keep their prior object references.
 */
export function mergeServerBoard(
  local: Board,
  server: Board,
  dragging: ReadonlySet<string>,
  canvas: "local" | "server" = "local",
  pendingNoteIds?: ReadonlySet<string>,
): Board {
  return reuseBoard(local, {
    cards: mergeServerCards(local.cards, server.cards, dragging),
    frames: canvas === "server" ? reuseById(local.frames, server.frames, sameCanvasFrame) : local.frames,
    edges: reuseById(local.edges, server.edges, sameEdge),
    marks: mergeMarks(local.marks, server.marks, pendingNoteIds),
    ink: canvas === "server" ? reuseById(local.ink, server.ink, sameInkShape) : local.ink,
    primitives: reuseById(local.primitives ?? [], server.primitives ?? [], samePrimitive),
    seq: Math.max(local.seq, server.seq),
  });
}

/** `next`, or `previous` itself when every part of the board is unchanged. */
export function reuseBoard(previous: Board, next: Board): Board {
  const unchanged =
    next.cards === previous.cards &&
    next.frames === previous.frames &&
    next.edges === previous.edges &&
    next.marks === previous.marks &&
    next.ink === previous.ink &&
    next.primitives === previous.primitives &&
    next.seq === previous.seq;
  return unchanged ? previous : next;
}

/** Apply one SSE/WS event. Returns null when the event is unknown and the caller should refetch the board. */
export function applyEvent(
  board: Board,
  event: DeskEvent,
  dragging: ReadonlySet<string>,
): Board | null {
  if (event.seq > 0 && event.seq <= board.seq) return board;
  const next = applyKnownEvent(board, event, dragging);
  if (next === null) return null;
  const seq = Math.max(board.seq, event.seq);
  return next === board && seq === board.seq ? board : { ...next, seq };
}

/** True when an SSE event came from an agent (or a legacy non-loopback stream without `authorKind`). */
export function isAgentEvent(event: DeskEvent): boolean {
  if (event.data.authorKind === "agent") return true;
  if (event.data.authorKind === "human") return false;
  return typeof event.data.instance === "string"
    ? event.data.instance !== "local@loopback"
    : true;
}

/** Stable fingerprint of human ink and frames, comparable between a local board and a fetched server board. */
export function canvasKey(board: Pick<Board, "ink" | "frames">): string {
  return JSON.stringify([board.ink.map(toInkShape), board.frames.map(toCanvasFrame)]);
}

export type Canvas = Pick<Board, "ink" | "frames">;

/** Structural equality for human ink and frames (same order and normalized fields), avoiding wire serialization. */
export function sameCanvas(left: Canvas, right: Canvas): boolean {
  return sameList(left.ink, right.ink, sameInkShape) && sameList(left.frames, right.frames, sameCanvasFrame);
}

const changedItems = <T extends { readonly id: string }>(
  base: readonly T[],
  latest: readonly T[],
  resend: ReadonlySet<string>,
  isSame: (left: T, right: T) => boolean,
): readonly T[] => {
  const known = new Map(base.map((item) => [item.id, item]));
  return latest.filter((item) => {
    const was = known.get(item.id);
    if (!was || resend.has(item.id)) return true;
    return was !== item && !isSame(was, item);
  });
};

const removedIds = (base: readonly { readonly id: string }[], latest: readonly { readonly id: string }[], resend: ReadonlySet<string>): string[] => {
  const kept = new Set(latest.map((item) => item.id));
  return [...new Set([...base.map((item) => item.id), ...resend])].filter((id) => !kept.has(id));
};

/**
 * The `PUT /v1/board/canvas` body that takes the server from `base` to `latest` and leaves everyone else's items
 * alone, or null when nothing changed. Ids in `resend` go out even if unchanged, since the server may hold another
 * version of them.
 */
export function canvasChanges(base: Canvas, latest: Canvas, resend: ReadonlySet<string>) {
  const changes = {
    upsertShapes: changedItems(base.ink, latest.ink, resend, sameInkShape),
    upsertFrames: changedItems(base.frames, latest.frames, resend, sameCanvasFrame),
    deleteShapeIds: removedIds(base.ink, latest.ink, resend),
    deleteFrameIds: removedIds(base.frames, latest.frames, resend),
  };
  if (Object.values(changes).every((items) => items.length === 0)) return null;
  // The server puts new items on top, so an undone delete also needs the order.
  const had = new Set([...base.ink, ...base.frames].map((item) => item.id));
  const restacked = [latest.ink, latest.frames].some((items) => {
    const firstNew = items.findIndex((item) => !had.has(item.id));
    return firstNew >= 0 && items.slice(firstNew).some((item) => had.has(item.id));
  });
  return restacked ? { ...changes, order: [...latest.frames, ...latest.ink].map((item) => item.id) } : changes;
}

/** Keep each snapshot's version of untouched records, including its own additions and deletions. */
function remoteItems<T extends { readonly id: string }>(base: readonly T[], incoming: readonly T[], equal: (a: T, b: T) => boolean) {
  const before = new Map(base.map(item => [item.id, item]));
  const writes = new Map(incoming.filter(item => {
    const old = before.get(item.id);
    return !old || !equal(old, item);
  }).map(item => [item.id, item]));
  const removed = new Set(before.keys());
  for (const item of incoming) removed.delete(item.id);
  return (items: readonly T[]): readonly T[] => {
    if (!writes.size && !removed.size) return items;
    const pending = new Map(writes);
    let changed = false;
    const kept: T[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (removed.has(item.id)) {
        changed = true;
        continue;
      }
      const replacement = pending.get(item.id);
      if (replacement !== undefined) {
        pending.delete(item.id);
        if (replacement !== item) changed = true;
        kept.push(replacement);
      } else {
        kept.push(item);
      }
    }
    for (const item of pending.values()) {
      changed = true;
      kept.push(item);
    }
    return changed ? kept : items;
  };
}

/** Cards the server merely echoed at their current spot keep each snapshot's own frame. */
function keepEchoedFrames(merged: readonly Card[], before: readonly Card[], echoed: ReadonlySet<string>): readonly Card[] {
  if (echoed.size === 0 || merged === before) return merged;
  const frames = new Map(before.map(c => [c.id, c.frame]));
  let restored = false;
  const adjusted = merged.map(c => {
    const frame = frames.get(c.id);
    if (!frame || !echoed.has(c.id) || frame === c.frame) return c;
    restored = true;
    return { ...c, frame };
  });
  if (!restored) return merged;
  return adjusted.length === before.length && adjusted.every((c, i) => sameCard(c, before[i]!)) ? before : adjusted;
}

/** Replace every inbound edge of the `changed` targets and drop edges of cards the server no longer has. */
function refreshEdges(edges: readonly Edge[], live: ReadonlySet<string>, changed: ReadonlyMap<string, Edge[]>): readonly Edge[] {
  const stale = (e: Edge) => !live.has(e.from) || !live.has(e.to) || changed.has(e.to);
  const added = [...changed.values()].flat();
  if (added.length === 0 && !edges.some(stale)) return edges;
  return [...edges.filter(e => !stale(e)), ...added];
}

/** Refresh the present from the server, but replay only remote edits through local undo and redo. */
export function boardRefresh(present: Board, synced: Canvas, server: Board, keepCanvas: boolean, dragging: ReadonlySet<string>, pendingNotes: ReadonlySet<string>) {
  const ink = keepCanvas ? undefined : remoteItems(synced.ink, server.ink, sameInkShape);
  const frames = keepCanvas ? undefined : remoteItems(synced.frames, server.frames, sameCanvasFrame);
  const changedEdges = changedIncomingEdges(present, server);
  const live = new Set(server.cards.map(c => c.id));
  const at = new Map(present.cards.map(c => [c.id, c.frame]));
  const echoed = new Set(server.cards.filter(c => {
    const frame = at.get(c.id);
    return frame && sameFrame(frame, c.frame);
  }).map(c => c.id));
  return (snapshot: Board): Board => {
    if (snapshot === present) return mergeServerBoard(snapshot, server, dragging, keepCanvas ? "local" : "server", pendingNotes);
    return reuseBoard(snapshot, {
      cards: keepEchoedFrames(mergeServerCards(snapshot.cards, server.cards, dragging), snapshot.cards, echoed),
      frames: frames?.(snapshot.frames) ?? snapshot.frames,
      edges: refreshEdges(snapshot.edges, live, changedEdges),
      marks: mergeMarks(snapshot.marks, server.marks, pendingNotes),
      ink: ink?.(snapshot.ink) ?? snapshot.ink,
      primitives: reuseById(snapshot.primitives ?? [], server.primitives ?? [], samePrimitive),
      seq: Math.max(snapshot.seq, server.seq),
    });
  };
}

function inboundEdges(edges: readonly Edge[]): Map<string, Edge[]> {
  const groups = new Map<string, Edge[]>();
  for (const edge of edges) {
    const group = groups.get(edge.to);
    if (group) group.push(edge);
    else groups.set(edge.to, [edge]);
  }
  return groups;
}

/** Undo and redo replace each live target's inbound edges, including an empty list for the last removal. */
export function changedIncomingEdges(previous: Board, next: Board): Map<string, Edge[]> {
  const changed = new Map<string, Edge[]>();
  if (previous.edges === next.edges) return changed;
  const live = new Set(next.cards.map((card) => card.id));
  const before = inboundEdges(previous.edges);
  const after = inboundEdges(next.edges);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (!live.has(id)) continue;
    const left = before.get(id) ?? [];
    const right = after.get(id) ?? [];
    // The wire omits client ids and rounds bend coordinates.
    const unchanged = left.length === right.length && left.every((edge, i) => {
      const other = right[i]!;
      return sameEdge(edge, other) || JSON.stringify(edgeWire(edge)) === JSON.stringify(edgeWire(other));
    });
    if (!unchanged) changed.set(id, right);
  }
  return changed;
}

/** Drops cards and every lineage edge touching them. */
export function removeCards(board: Board, ids: ReadonlySet<string>): Board {
  if (!board.cards.some((card) => ids.has(card.id))) return board;
  return {
    ...board,
    cards: board.cards.filter((card) => !ids.has(card.id)),
    edges: board.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to)),
  };
}

// ── Event reducers & collection merging ─────────────────────────────────────

function applyKnownEvent(
  board: Board,
  event: DeskEvent,
  dragging: ReadonlySet<string>,
): Board | null {
  const payload = event.data.card ?? event.data.mark ?? event.data;
  if (CARD_EVENTS.has(event.type)) return upsertCard(board, payload, dragging);
  if (FRAME_EVENTS.has(event.type)) return patchFrame(board, event.data, dragging);
  if (MARK_EVENTS.has(event.type)) return upsertMark(board, payload);
  if (event.type === "card.deleted") {
    return removeCards(board, new Set([readString(event.data.cardId ?? event.data.id, "")]));
  }
  return null;
}

function upsertCard(board: Board, rawCard: unknown, dragging: ReadonlySet<string>): Board | null {
  const cardId = isObj(rawCard) ? rawCard.id : undefined;
  const previous = board.cards.find((card) => card.id === cardId);
  const parsed = toCard(rawCard, previous);
  if (!parsed) return null;
  const card = reuseCard(previous, guardDrag(parsed, previous, dragging));
  if (previous) {
    if (card === previous) return board;
    return { ...board, cards: board.cards.map((entry) => (entry.id === card.id ? card : entry)) };
  }
  const topOrder = board.cards.reduce((max, entry) => Math.max(max, entry.order), -1);
  return { ...board, cards: [...board.cards, { ...card, order: topOrder + 1 }] };
}

function patchFrame(board: Board, data: Loose, dragging: ReadonlySet<string>): Board | null {
  const cardId = readString(data.cardId ?? data.id, "");
  const previous = board.cards.find((card) => card.id === cardId);
  const source = isObj(data.frame) ? data.frame : data;
  const hasGeometry =
    typeof source.x === "number" ||
    typeof source.y === "number" ||
    typeof source.w === "number" ||
    typeof source.h === "number";
  if (!previous || !hasGeometry) return null;
  return upsertCard(board, { id: cardId, frame: { ...previous.frame, ...source } }, dragging);
}

function upsertMark(board: Board, rawMark: unknown): Board | null {
  const mark = toMark(rawMark);
  if (!mark) return null;
  const previous = board.marks.find((entry) => entry.id === mark.id);
  const merged = previous ? { ...previous, ...mark, note: mark.note ?? previous.note } : mark;
  const nextMark = previous && sameMark(previous, merged) ? previous : merged;
  const marks = replaceOrAppendMark(board.marks, previous, nextMark);
  const shapes = markShapes(rawMark);
  const ink = shapes.length
    ? reuseById(
        board.ink,
        [...board.ink.filter((shape) => shape.markId !== mark.id), ...shapes],
        sameInkShape,
      )
    : board.ink;
  if (marks === board.marks && ink === board.ink) return board;
  return { ...board, marks, ink };
}

function replaceOrAppendMark(
  marks: readonly Mark[],
  previous: Mark | undefined,
  nextMark: Mark,
): readonly Mark[] {
  if (!previous) return [...marks, nextMark];
  if (nextMark === previous) return marks;
  return marks.map((entry) => (entry.id === nextMark.id ? nextMark : entry));
}

function mergeServerCards(
  localCards: readonly Card[],
  serverCards: readonly Card[],
  dragging: ReadonlySet<string>,
): readonly Card[] {
  // Preserve local DOM order for live iframes. New cards keep their relative server order.
  const remaining = new Map<string, Card>();
  for (const card of serverCards) remaining.set(card.id, card);
  const nextCards: Card[] = [];
  for (const previous of localCards) {
    const card = remaining.get(previous.id);
    if (!card) {
      // Still fetching: only this browser knows this card, and removes it once the post arrives or fails.
      if (previous.id.startsWith("x-pending-") && previous.x?.pending) nextCards.push(previous);
      continue;
    }
    remaining.delete(previous.id);
    const hydrated = card.image || !previous.image ? card : { ...card, image: previous.image };
    nextCards.push(reuseCard(previous, guardDrag(hydrated, previous, dragging)));
  }
  for (const card of remaining.values()) nextCards.push(card);
  return nextCards.length === localCards.length && nextCards.every((card, i) => card === localCards[i])
    ? localCards
    : nextCards;
}

/** Keep the local x/y of a card the human is dragging right now; everything else follows the server. */
function guardDrag(next: Card, previous: Card | undefined, dragging: ReadonlySet<string>): Card {
  if (!previous || !dragging.has(next.id)) return next;
  return { ...next, frame: { ...next.frame, x: previous.frame.x, y: previous.frame.y } };
}

/** Server marks win, keeping each note's stable React key, unposted local notes, and active local drafts. */
function mergeMarks(
  localMarks: readonly Mark[],
  serverMarks: readonly Mark[],
  pendingNoteIds?: ReadonlySet<string>,
): readonly Mark[] {
  const localById = new Map(localMarks.map((mark) => [mark.id, mark]));
  const merged = serverMarks.map((serverMark) => {
    const previous = localById.get(serverMark.id);
    if (!previous) return serverMark;
    const withKey = previous.clientKey ? { ...serverMark, clientKey: previous.clientKey } : serverMark;
    const next =
      pendingNoteIds?.has(serverMark.id) && previous.note
        ? { ...withKey, note: previous.note, targetRef: previous.targetRef, cardId: previous.cardId }
        : withKey;
    return sameMark(previous, next) ? previous : next;
  });
  const localOnly = localMarks.filter((mark) => mark.id.startsWith("local-"));
  const combined = localOnly.length === 0 ? merged : [...merged, ...localOnly];
  if (
    combined.length === localMarks.length &&
    combined.every((mark, index) => mark === localMarks[index])
  ) {
    return localMarks;
  }
  return combined;
}

// ── Structural sharing helpers (preserve referential identity across rebase/merge) ──

/** Reuse unchanged item references from `previous` by id, and return `previous` itself when every slot matches. */
function reuseById<T extends { readonly id: string }>(
  previous: readonly T[],
  next: readonly T[],
  isSame: (left: T, right: T) => boolean,
): readonly T[] {
  if (previous === next) return previous;
  if (previous.length === 0) return next.length === 0 ? previous : next;
  const byId = new Map<string, T>();
  for (let index = 0; index < previous.length; index++) {
    const item = previous[index]!;
    byId.set(item.id, item);
  }
  let allSame = previous.length === next.length;
  const output: T[] = new Array(next.length);
  for (let index = 0; index < next.length; index++) {
    const item = next[index]!;
    const existing = byId.get(item.id);
    const kept = existing !== undefined && isSame(existing, item) ? existing : item;
    output[index] = kept;
    if (allSame && kept !== previous[index]) allSame = false;
  }
  return allSame ? previous : output;
}

function reuseCard(previous: Card | undefined, next: Card): Card {
  if (!previous) return next;
  if (sameCard(previous, next)) return previous;
  const frame = sameFrame(previous.frame, next.frame) ? previous.frame : next.frame;
  const x = sameXPost(previous.x, next.x) ? previous.x : next.x;
  const image = sameImage(previous.image, next.image) ? previous.image : next.image;
  if (frame === next.frame && x === next.x && image === next.image) return next;
  return { ...next, frame, x, image };
}
