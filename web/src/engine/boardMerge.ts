import { isObj, type Loose } from "./loose";
import { detachOrphanNotes } from "./notes";
import { resolveBindingsFrom } from "./snap";
import {
  CARD_EVENTS,
  edgeWire,
  FRAME_EVENTS,
  MARK_EVENTS,
  markShapes,
  readString,
  toCanvasFrame,
  toCard,
  toInkShape,
  toMark,
  type DeskEvent,
} from "./wireDecode";
import type {
  AgentPrimitive,
  ArrowBinding,
  Board,
  Bounds,
  CanvasFrame,
  CanvasMembership,
  LineStyle,
  RichTextRun,
  TextStyle,
  Card,
  Edge,
  Frame,
  ImageContent,
  InkPoint,
  InkShape,
  LineRange,
  Mark,
  MarkElement,
  MarkNoteData,
  MarkReply,
  MarkTargetRef,
  Point,
  SectionAnchor,
  XMedia,
  XPost,
} from "../types";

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
  const cards = mergeServerCards(local.cards, server.cards, dragging);
  const frames =
    canvas === "server" ? reuseById(local.frames, server.frames, sameCanvasFrame) : local.frames;
  const edges = reuseById(local.edges, server.edges, sameEdge);
  const marks = mergeMarks(local.marks, server.marks, pendingNoteIds);
  const ink = canvas === "server" ? reuseById(local.ink, server.ink, sameInkShape) : local.ink;
  const primitives = reuseById(local.primitives ?? [], server.primitives ?? [], samePrimitive);
  const seq = Math.max(local.seq, server.seq);

  const unchanged =
    cards === local.cards &&
    frames === local.frames &&
    edges === local.edges &&
    marks === local.marks &&
    ink === local.ink &&
    primitives === local.primitives &&
    seq === local.seq;
  if (unchanged) return local;
  return { cards, frames, edges, marks, ink, primitives, seq };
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

type Canvas = Pick<Board, "ink" | "frames">;

/** Structural equality for human ink and frames (same order and normalized fields), avoiding wire serialization. */
export function sameCanvas(left: Canvas, right: Canvas): boolean {
  if (left === right) return true;
  if (left.ink !== right.ink) {
    if (left.ink.length !== right.ink.length) return false;
    for (let i = 0; i < left.ink.length; i++) {
      if (!sameInkShape(left.ink[i]!, right.ink[i]!)) return false;
    }
  }
  if (left.frames !== right.frames) {
    if (left.frames.length !== right.frames.length) return false;
    for (let i = 0; i < left.frames.length; i++) {
      if (!sameCanvasFrame(left.frames[i]!, right.frames[i]!)) return false;
    }
  }
  return true;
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

/** Refresh the present from the server, but replay only remote edits through local undo and redo. */
export function boardRefresh(present: Board, synced: Canvas, server: Board, keepCanvas: boolean, dragging: ReadonlySet<string>, pendingNotes: ReadonlySet<string>) {
  const ink = keepCanvas ? undefined : remoteItems(synced.ink, server.ink, sameInkShape);
  const frames = keepCanvas ? undefined : remoteItems(synced.frames, server.frames, sameCanvasFrame);
  const changedEdges = changedIncomingEdges(present, server);
  const changedEdgesList = changedEdges.size > 0 ? [...changedEdges.values()].flat() : [];
  const live = new Set(server.cards.map(c => c.id));
  const at = new Map(present.cards.map(c => [c.id, c.frame]));
  const echoed = new Set(server.cards.filter(c => {
    const frame = at.get(c.id);
    return frame && sameFrame(frame, c.frame);
  }).map(c => c.id));
  return (snapshot: Board): Board => {
    if (snapshot === present) return mergeServerBoard(snapshot, server, dragging, keepCanvas ? "local" : "server", pendingNotes);
    const mergedCards = mergeServerCards(snapshot.cards, server.cards, dragging);
    let cards = mergedCards;
    if (echoed.size > 0 && mergedCards !== snapshot.cards) {
      const old = new Map(snapshot.cards.map(c => [c.id, c.frame]));
      let restored = false;
      const adjusted = mergedCards.map(c => {
        const frame = old.get(c.id);
        if (frame && echoed.has(c.id) && frame !== c.frame) {
          restored = true;
          return { ...c, frame };
        }
        return c;
      });
      if (restored) {
        cards = adjusted.length === snapshot.cards.length && adjusted.every((c, i) => sameCard(c, snapshot.cards[i]!))
          ? snapshot.cards
          : adjusted;
      }
    }
    const marks = mergeMarks(snapshot.marks, server.marks, pendingNotes);
    const primitives = reuseById(snapshot.primitives ?? [], server.primitives ?? [], samePrimitive);
    const nextInk = ink?.(snapshot.ink) ?? snapshot.ink;
    const nextFrames = frames?.(snapshot.frames) ?? snapshot.frames;
    let edges = snapshot.edges;
    const dropSomeEdge = snapshot.edges.some(e => !live.has(e.from) || !live.has(e.to) || changedEdges.has(e.to));
    if (dropSomeEdge || changedEdgesList.length > 0) {
      const kept = dropSomeEdge
        ? snapshot.edges.filter(e => live.has(e.from) && live.has(e.to) && !changedEdges.has(e.to))
        : snapshot.edges;
      edges = changedEdgesList.length > 0 ? kept.concat(changedEdgesList) : kept;
    }
    const seq = Math.max(snapshot.seq, server.seq);
    if (
      cards === snapshot.cards &&
      nextFrames === snapshot.frames &&
      edges === snapshot.edges &&
      marks === snapshot.marks &&
      nextInk === snapshot.ink &&
      primitives === snapshot.primitives &&
      seq === snapshot.seq
    ) {
      return snapshot;
    }
    return { cards, frames: nextFrames, edges, marks, ink: nextInk, primitives, seq };
  };
}

/**
 * Pure-data remote rebase index: tracks the latest history version at which remote updates touched
 * each entity id (bounded by current board size, never growing with event count or storing closures).
 */
export interface RemoteRebaseState {
  readonly cardAdded: ReadonlyMap<string, number>;
  readonly cardDeleted: ReadonlyMap<string, number>;
  readonly cardMeta: ReadonlyMap<string, number>;
  readonly cardFrame: ReadonlyMap<string, number>;
  readonly cardOrderEpoch: number;
  readonly edgesTo: ReadonlyMap<string, number>;
  readonly ink: ReadonlyMap<string, number>;
  readonly frames: ReadonlyMap<string, number>;
  readonly markFull: ReadonlyMap<string, number>;
  readonly markMeta: ReadonlyMap<string, number>;
  readonly primitivesEpoch: number;
  readonly seqEpoch: number;
}

const EMPTY_EPOCH_MAP: ReadonlyMap<string, number> = new Map();

export const EMPTY_REMOTE_REBASE: RemoteRebaseState = {
  cardAdded: EMPTY_EPOCH_MAP,
  cardDeleted: EMPTY_EPOCH_MAP,
  cardMeta: EMPTY_EPOCH_MAP,
  cardFrame: EMPTY_EPOCH_MAP,
  cardOrderEpoch: 0,
  edgesTo: EMPTY_EPOCH_MAP,
  ink: EMPTY_EPOCH_MAP,
  frames: EMPTY_EPOCH_MAP,
  markFull: EMPTY_EPOCH_MAP,
  markMeta: EMPTY_EPOCH_MAP,
  primitivesEpoch: 0,
  seqEpoch: 0,
};

function hasEpochAfter(map: ReadonlyMap<string, number>, version: number): boolean {
  for (const v of map.values()) if (v > version) return true;
  return false;
}

function sameCardMeta(left: Card, right: Card): boolean {
  return (
    left.kind === right.kind &&
    left.title === right.title &&
    left.rev === right.rev &&
    left.url === right.url &&
    left.pngUrl === right.pngUrl &&
    left.srcdoc === right.srcdoc &&
    sameXPost(left.x, right.x) &&
    sameImage(left.image, right.image)
  );
}

function sameMarkLocalFields(left: Mark, right: Mark): boolean {
  return (
    left.cardId === right.cardId &&
    sameTargetRef(left.targetRef, right.targetRef) &&
    sameNoteData(left.note, right.note)
  );
}

function recordCollectionChanges<T extends { readonly id: string }>(
  base: readonly T[],
  incoming: readonly T[],
  equal: (left: T, right: T) => boolean,
  existing: ReadonlyMap<string, number>,
  version: number,
): ReadonlyMap<string, number> {
  if (base === incoming) return existing;
  const before = new Map<string, T>();
  for (const item of base) before.set(item.id, item);
  let next: Map<string, number> | null = null;
  const mark = (id: string): void => {
    next ??= new Map(existing);
    next.set(id, version);
  };
  for (const item of incoming) {
    const old = before.get(item.id);
    if (!old) {
      mark(item.id);
    } else {
      before.delete(item.id);
      if (old !== item && !equal(old, item)) mark(item.id);
    }
  }
  for (const id of before.keys()) mark(id);
  return next ?? existing;
}

function recordBoardCoreDiff(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  after: Board,
  pendingNotes: ReadonlySet<string>,
  changedEdgeTargets: ReadonlySet<string> | null,
  canvasDiff: { readonly synced: Canvas; readonly server: Board } | null,
): RemoteRebaseState {
  if (before === after && !changedEdgeTargets?.size && !canvasDiff) return remote;
  let cardAdded: Map<string, number> | null = null;
  let cardDeleted: Map<string, number> | null = null;
  let cardMeta: Map<string, number> | null = null;
  let cardFrame: Map<string, number> | null = null;
  let cardOrderEpoch = remote.cardOrderEpoch;

  if (before.cards !== after.cards) {
    const beforeById = new Map<string, Card>();
    for (const c of before.cards) beforeById.set(c.id, c);
    for (const c of after.cards) {
      const prev = beforeById.get(c.id);
      if (!prev) {
        (cardAdded ??= new Map(remote.cardAdded)).set(c.id, version);
        (cardFrame ??= new Map(remote.cardFrame)).set(c.id, version);
        (cardMeta ??= new Map(remote.cardMeta)).set(c.id, version);
      } else {
        beforeById.delete(c.id);
        if (prev !== c) {
          if (!sameFrame(prev.frame, c.frame)) (cardFrame ??= new Map(remote.cardFrame)).set(c.id, version);
          if (prev.order !== c.order) cardOrderEpoch = version;
          if (!sameCardMeta(prev, c)) (cardMeta ??= new Map(remote.cardMeta)).set(c.id, version);
        }
      }
    }
    for (const id of beforeById.keys()) {
      (cardDeleted ??= new Map(remote.cardDeleted)).set(id, version);
      if (remote.cardAdded.has(id) || cardAdded?.has(id)) (cardAdded ??= new Map(remote.cardAdded)).delete(id);
      if (remote.cardFrame.has(id) || cardFrame?.has(id)) (cardFrame ??= new Map(remote.cardFrame)).delete(id);
      if (remote.cardMeta.has(id) || cardMeta?.has(id)) (cardMeta ??= new Map(remote.cardMeta)).delete(id);
    }
  }

  let edgesTo: Map<string, number> | null = null;
  if (changedEdgeTargets && changedEdgeTargets.size > 0) {
    edgesTo = new Map(remote.edgesTo);
    for (const to of changedEdgeTargets) edgesTo.set(to, version);
  }

  const ink = canvasDiff
    ? recordCollectionChanges(canvasDiff.synced.ink, canvasDiff.server.ink, sameInkShape, remote.ink, version)
    : recordCollectionChanges(before.ink, after.ink, sameInkShape, remote.ink, version);

  const frames = canvasDiff
    ? recordCollectionChanges(canvasDiff.synced.frames, canvasDiff.server.frames, sameCanvasFrame, remote.frames, version)
    : recordCollectionChanges(before.frames, after.frames, sameCanvasFrame, remote.frames, version);

  let markFull: Map<string, number> | null = null;
  let markMeta: Map<string, number> | null = null;
  if (before.marks !== after.marks) {
    const beforeById = new Map<string, Mark>();
    for (const m of before.marks) beforeById.set(m.id, m);
    for (const m of after.marks) {
      const prev = beforeById.get(m.id);
      if (!prev) {
        (markFull ??= new Map(remote.markFull)).set(m.id, version);
      } else {
        beforeById.delete(m.id);
        if (prev !== m) {
          if (pendingNotes.has(m.id) || sameMarkLocalFields(prev, m)) {
            (markMeta ??= new Map(remote.markMeta)).set(m.id, version);
          } else {
            (markFull ??= new Map(remote.markFull)).set(m.id, version);
          }
        }
      }
    }
    for (const id of beforeById.keys()) {
      (markFull ??= new Map(remote.markFull)).set(id, version);
    }
  }

  const primitivesEpoch = before.primitives !== after.primitives ? version : remote.primitivesEpoch;
  const seqEpoch = before.seq !== after.seq ? version : remote.seqEpoch;

  if (
    !cardAdded &&
    !cardDeleted &&
    !cardMeta &&
    !cardFrame &&
    cardOrderEpoch === remote.cardOrderEpoch &&
    !edgesTo &&
    ink === remote.ink &&
    frames === remote.frames &&
    !markFull &&
    !markMeta &&
    primitivesEpoch === remote.primitivesEpoch &&
    seqEpoch === remote.seqEpoch
  ) {
    return remote;
  }

  return {
    cardAdded: cardAdded ?? remote.cardAdded,
    cardDeleted: cardDeleted ?? remote.cardDeleted,
    cardMeta: cardMeta ?? remote.cardMeta,
    cardFrame: cardFrame ?? remote.cardFrame,
    cardOrderEpoch,
    edgesTo: edgesTo ?? remote.edgesTo,
    ink,
    frames,
    markFull: markFull ?? remote.markFull,
    markMeta: markMeta ?? remote.markMeta,
    primitivesEpoch,
    seqEpoch,
  };
}

/** Record remote changes applied to `present` by an SSE event, card delete, or transient card add. */
export function recordRemoteBoardDiff(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  after: Board,
  pendingNotes: ReadonlySet<string>,
): RemoteRebaseState {
  return recordBoardCoreDiff(remote, version, before, after, pendingNotes, null, null);
}

/** Record remote changes applied to `present` by a full server refresh without touching dormant snapshots. */
export function recordRemoteRefresh(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  synced: Canvas,
  server: Board,
  after: Board,
  keepCanvas: boolean,
  pendingNotes: ReadonlySet<string>,
): RemoteRebaseState {
  const changedEdges = changedIncomingEdges(before, after);
  const edgeTargets = changedEdges.size > 0 ? new Set(changedEdges.keys()) : null;
  const canvasDiff = keepCanvas ? null : { synced, server };
  return recordBoardCoreDiff(remote, version, before, after, pendingNotes, edgeTargets, canvasDiff);
}

function reconcileByEpoch<T extends { readonly id: string }>(
  items: readonly T[],
  reference: readonly T[],
  epochs: ReadonlyMap<string, number>,
  snapshotVersion: number,
): readonly T[] {
  if (!hasEpochAfter(epochs, snapshotVersion)) return items;
  const refById = new Map<string, T>();
  for (const item of reference) refById.set(item.id, item);
  const placed = new Set<string>();
  let changed = false;
  const next: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if ((epochs.get(item.id) ?? 0) > snapshotVersion) {
      const replacement = refById.get(item.id);
      if (replacement !== undefined) {
        placed.add(item.id);
        if (replacement !== item) changed = true;
        next.push(replacement);
      } else {
        changed = true;
      }
    } else {
      placed.add(item.id);
      next.push(item);
    }
  }
  for (const item of reference) {
    if ((epochs.get(item.id) ?? 0) > snapshotVersion && !placed.has(item.id)) {
      changed = true;
      next.push(item);
    }
  }
  return changed ? next : items;
}

/**
 * Bring one dormant undo/redo snapshot up to date with all remote changes since `snapshotVersion`,
 * preserving the snapshot's own local edits and settling orphan notes and arrow bindings once.
 */
export function reconcileBoard(
  snapshot: Board,
  snapshotVersion: number,
  reference: Board,
  remote: RemoteRebaseState,
): Board {
  const hasCardDeletes = hasEpochAfter(remote.cardDeleted, snapshotVersion);
  const hasCardAdds = hasEpochAfter(remote.cardAdded, snapshotVersion);
  const hasCardMeta = hasEpochAfter(remote.cardMeta, snapshotVersion);
  const hasCardFrame = hasEpochAfter(remote.cardFrame, snapshotVersion);
  const orderChanged = remote.cardOrderEpoch > snapshotVersion;

  let cards = snapshot.cards;
  let addedCards: Card[] | null = null;
  if (hasCardDeletes || hasCardAdds || hasCardMeta || hasCardFrame || orderChanged) {
    const refById = new Map<string, Card>();
    for (const c of reference.cards) refById.set(c.id, c);
    const seen = hasCardAdds ? new Set<string>() : null;
    let changed = false;
    const nextCards: Card[] = [];
    for (let i = 0; i < snapshot.cards.length; i++) {
      const c = snapshot.cards[i]!;
      if ((remote.cardDeleted.get(c.id) ?? 0) > snapshotVersion) {
        changed = true;
        continue;
      }
      seen?.add(c.id);
      const cur = refById.get(c.id);
      if (!cur) {
        nextCards.push(c);
        continue;
      }
      const takeFrame = (remote.cardFrame.get(c.id) ?? 0) > snapshotVersion;
      const takeMeta = (remote.cardMeta.get(c.id) ?? 0) > snapshotVersion;
      if (!takeFrame && !takeMeta && !orderChanged) {
        nextCards.push(c);
        continue;
      }
      let nextCard: Card;
      if (takeFrame && takeMeta && orderChanged) {
        nextCard = sameCard(c, cur) ? c : cur;
      } else {
        const base = takeMeta ? cur : c;
        const frame = takeFrame ? cur.frame : c.frame;
        const order = orderChanged ? cur.order : c.order;
        const candidate =
          frame === base.frame && order === base.order ? base : { ...base, frame, order };
        nextCard = sameCard(c, candidate) ? c : sameCard(cur, candidate) ? cur : candidate;
      }
      if (nextCard !== c) changed = true;
      nextCards.push(nextCard);
    }
    if (seen) {
      for (const cur of reference.cards) {
        const addedAt = remote.cardAdded.get(cur.id) ?? 0;
        const deletedAt = remote.cardDeleted.get(cur.id) ?? 0;
        if (!seen.has(cur.id) && addedAt > snapshotVersion && addedAt > deletedAt) {
          (addedCards ??= []).push(cur);
        }
      }
    }
    if (changed) cards = nextCards;
  }

  const hasEdgeChanges = hasEpochAfter(remote.edgesTo, snapshotVersion);
  let edges = snapshot.edges;
  if (hasCardDeletes || hasEdgeChanges) {
    const liveCards = hasCardDeletes ? new Set(cards.map((c) => c.id)) : null;
    const isLiveOld = (e: Edge): boolean => !liveCards || (liveCards.has(e.from) && liveCards.has(e.to));
    const liveWithAdded =
      liveCards && addedCards
        ? new Set([...liveCards, ...addedCards.map((c) => c.id)])
        : liveCards;
    const isLiveNew = (e: Edge): boolean => !liveWithAdded || (liveWithAdded.has(e.from) && liveWithAdded.has(e.to));
    let changed = false;
    const nextEdges: Edge[] = [];
    for (let i = 0; i < snapshot.edges.length; i++) {
      const e = snapshot.edges[i]!;
      if (!isLiveOld(e) || (remote.edgesTo.get(e.to) ?? 0) > snapshotVersion) {
        changed = true;
      } else {
        nextEdges.push(e);
      }
    }
    if (hasEdgeChanges) {
      for (const e of reference.edges) {
        if ((remote.edgesTo.get(e.to) ?? 0) > snapshotVersion && isLiveNew(e)) {
          changed = true;
          nextEdges.push(e);
        }
      }
    }
    if (changed) {
      edges =
        nextEdges.length === snapshot.edges.length &&
        nextEdges.every((e, i) => sameEdge(e, snapshot.edges[i]!))
          ? snapshot.edges
          : nextEdges;
    }
  }

  const ink = reconcileByEpoch(snapshot.ink, reference.ink, remote.ink, snapshotVersion);
  const frames = reconcileByEpoch(snapshot.frames, reference.frames, remote.frames, snapshotVersion);

  const hasMarkFull = hasEpochAfter(remote.markFull, snapshotVersion);
  const hasMarkMeta = hasEpochAfter(remote.markMeta, snapshotVersion);
  let marks = snapshot.marks;
  if (hasMarkFull || hasMarkMeta) {
    const refById = new Map<string, Mark>();
    for (const m of reference.marks) refById.set(m.id, m);
    const placed = new Set<string>();
    let changed = false;
    const nextMarks: Mark[] = [];
    for (let i = 0; i < snapshot.marks.length; i++) {
      const m = snapshot.marks[i]!;
      const full = (remote.markFull.get(m.id) ?? 0) > snapshotVersion;
      const meta = (remote.markMeta.get(m.id) ?? 0) > snapshotVersion;
      if (full || meta) {
        const cur = refById.get(m.id);
        if (!cur) {
          changed = true;
          continue;
        }
        placed.add(m.id);
        let kept: Mark;
        if (full) {
          const candidate = m.clientKey && !cur.clientKey ? { ...cur, clientKey: m.clientKey } : cur;
          kept = sameMark(m, candidate) ? m : candidate;
        } else {
          const candidate: Mark = {
            ...cur,
            ...(m.clientKey ? { clientKey: m.clientKey } : {}),
            ...(m.note ? { note: m.note, cardId: m.cardId, targetRef: m.targetRef } : {}),
          };
          kept = sameMark(m, candidate) ? m : candidate;
        }
        if (kept !== m) changed = true;
        nextMarks.push(kept);
      } else {
        placed.add(m.id);
        nextMarks.push(m);
      }
    }
    for (const cur of reference.marks) {
      if (
        !placed.has(cur.id) &&
        ((remote.markFull.get(cur.id) ?? 0) > snapshotVersion || (remote.markMeta.get(cur.id) ?? 0) > snapshotVersion)
      ) {
        changed = true;
        nextMarks.push(cur);
      }
    }
    if (changed) marks = nextMarks;
  }

  const primitives =
    remote.primitivesEpoch > snapshotVersion ? reference.primitives : snapshot.primitives;
  const seq =
    remote.seqEpoch > snapshotVersion ? Math.max(snapshot.seq, reference.seq) : snapshot.seq;

  if (
    cards === snapshot.cards &&
    addedCards === null &&
    frames === snapshot.frames &&
    edges === snapshot.edges &&
    marks === snapshot.marks &&
    ink === snapshot.ink &&
    primitives === snapshot.primitives &&
    seq === snapshot.seq
  ) {
    return snapshot;
  }
  const merged: Board = {
    cards,
    frames,
    edges,
    marks,
    ink,
    ...(primitives !== undefined ? { primitives } : {}),
    seq,
  };
  const settled = resolveBindingsFrom(snapshot, detachOrphanNotes(snapshot, merged));
  return addedCards ? { ...settled, cards: [...settled.cards, ...addedCards] } : settled;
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

function sameFrame(left: Frame, right: Frame): boolean {
  return (
    left === right ||
    (left.x === right.x &&
      left.y === right.y &&
      left.w === right.w &&
      left.h === right.h &&
      left.heightMode === right.heightMode)
  );
}

function sameOptionalPoint(left: Point | undefined, right: Point | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.x === right.x && left.y === right.y;
}

function sameBounds(left: Bounds | undefined, right: Bounds | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sameXMedia(
  left: readonly XMedia[] | undefined,
  right: readonly XMedia[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const itemA = left[index]!;
    const itemB = right[index]!;
    if (itemA.type !== itemB.type || itemA.url !== itemB.url || itemA.poster !== itemB.poster) {
      return false;
    }
  }
  return true;
}

function sameXPost(left: XPost | undefined, right: XPost | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.url !== right.url ||
    left.text !== right.text ||
    left.createdAt !== right.createdAt ||
    left.pending !== right.pending ||
    left.author.name !== right.author.name ||
    left.author.handle !== right.author.handle ||
    left.author.avatarUrl !== right.author.avatarUrl
  ) {
    return false;
  }
  if (left.quote !== right.quote) {
    const qA = left.quote;
    const qB = right.quote;
    if (
      !qA ||
      !qB ||
      qA.text !== qB.text ||
      qA.author.name !== qB.author.name ||
      qA.author.handle !== qB.author.handle ||
      qA.author.avatarUrl !== qB.author.avatarUrl
    ) {
      return false;
    }
  }
  if (left.article !== right.article) {
    const aA = left.article;
    const aB = right.article;
    if (!aA || !aB || aA.title !== aB.title || aA.excerpt !== aB.excerpt || aA.markdown !== aB.markdown) {
      return false;
    }
  }
  if (left.snapshot !== right.snapshot) {
    const sA = left.snapshot;
    const sB = right.snapshot;
    if (!sA || !sB || sA.url !== sB.url || sA.width !== sB.width || sA.height !== sB.height) {
      return false;
    }
  }
  return sameStringArray(left.mediaUrls, right.mediaUrls) && sameXMedia(left.media, right.media);
}

function sameImage(left: ImageContent | undefined, right: ImageContent | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.url === right.url &&
    left.alt === right.alt &&
    left.naturalWidth === right.naturalWidth &&
    left.naturalHeight === right.naturalHeight &&
    left.caption === right.caption
  );
}

function sameCard(left: Card, right: Card): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.kind === right.kind &&
      left.title === right.title &&
      left.rev === right.rev &&
      left.order === right.order &&
      left.url === right.url &&
      left.pngUrl === right.pngUrl &&
      left.srcdoc === right.srcdoc &&
      sameFrame(left.frame, right.frame) &&
      sameXPost(left.x, right.x) &&
      sameImage(left.image, right.image))
  );
}

function sameEdge(left: Edge, right: Edge): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.from === right.from &&
      left.to === right.to &&
      left.style === right.style &&
      left.routing === right.routing &&
      left.color === right.color &&
      sameOptionalPoint(left.bend, right.bend))
  );
}

function samePoints(left: readonly Point[] | undefined, right: readonly Point[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const pointA = left[index]!;
    const pointB = right[index]!;
    if (pointA.x !== pointB.x || pointA.y !== pointB.y) return false;
  }
  return true;
}

function sameRichText(left: readonly RichTextRun[] | undefined, right: readonly RichTextRun[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const runA = left[index]!;
    const runB = right[index]!;
    if (
      runA.text !== runB.text ||
      runA.bold !== runB.bold ||
      runA.italic !== runB.italic ||
      runA.underline !== runB.underline ||
      runA.strike !== runB.strike ||
      runA.code !== runB.code
    ) {
      return false;
    }
  }
  return true;
}

function sameMembership(a: CanvasMembership, b: CanvasMembership) {
  return (
    (a.groupId || undefined) === (b.groupId || undefined) &&
    (a.parentId || undefined) === (b.parentId || undefined) &&
    a.locked === b.locked
  );
}

function sameLineStyle(a: LineStyle, b: LineStyle) {
  return (
    a.arrowheadStart === b.arrowheadStart &&
    a.arrowheadEnd === b.arrowheadEnd &&
    a.spline === b.spline &&
    samePoints(a.waypoints, b.waypoints)
  );
}

function sameTextStyle(a: TextStyle, b: TextStyle) {
  return (
    a.fontFamily === b.fontFamily &&
    a.align === b.align &&
    a.verticalAlign === b.verticalAlign &&
    a.autoSize === b.autoSize &&
    a.labelColor === b.labelColor &&
    sameRichText(a.richText, b.richText)
  );
}

function sameCanvasFrame(left: CanvasFrame, right: CanvasFrame): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.name === right.name &&
      sameMembership(left, right) && left.clip === right.clip &&
      left.x === right.x &&
      left.y === right.y &&
      left.w === right.w &&
      left.h === right.h)
  );
}

function sameNoteData(left: MarkNoteData | undefined, right: MarkNoteData | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.text === right.text &&
    left.dx === right.dx &&
    left.dy === right.dy &&
    left.tone === right.tone &&
    left.w === right.w &&
    left.h === right.h
  );
}

function sameTargetRef(left: MarkTargetRef | undefined, right: MarkTargetRef | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.kind === right.kind && left.id === right.id;
}

function sameLineRange(left: LineRange | undefined, right: LineRange | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.start === right.start && left.end === right.end;
}

function sameRecord(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index++) {
    const key = leftKeys[index]!;
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function sameElement(left: MarkElement | undefined, right: MarkElement | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.selector === right.selector &&
    left.tag === right.tag &&
    left.textSnippet === right.textSnippet &&
    left.outerHtmlSnippet === right.outerHtmlSnippet &&
    sameBounds(left.rect, right.rect) &&
    sameRecord(left.styles, right.styles)
  );
}

function sameReplies(
  left: readonly MarkReply[] | undefined,
  right: readonly MarkReply[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const replyA = left[index]!;
    const replyB = right[index]!;
    if (
      replyA.instance !== replyB.instance ||
      replyA.body !== replyB.body ||
      replyA.status !== replyB.status ||
      replyA.at !== replyB.at
    ) {
      return false;
    }
  }
  return true;
}

function sameMark(left: Mark, right: Mark): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.clientKey === right.clientKey &&
      left.label === right.label &&
      left.cardId === right.cardId &&
      left.status === right.status &&
      left.submittedAt === right.submittedAt &&
      left.authorKind === right.authorKind &&
      left.author === right.author &&
      sameTargetRef(left.targetRef, right.targetRef) &&
      sameNoteData(left.note, right.note) &&
      sameLineRange(left.lineRange, right.lineRange) &&
      sameElement(left.element, right.element) &&
      sameReplies(left.replies, right.replies))
  );
}

function sameBinding(left: ArrowBinding | undefined, right: ArrowBinding | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.targetKind === right.targetKind &&
    left.targetId === right.targetId &&
    left.anchor === right.anchor
  );
}

function sameSectionAnchor(
  left: SectionAnchor | undefined,
  right: SectionAnchor | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.selector === right.selector &&
    (left.textSnippet || undefined) === (right.textSnippet || undefined) &&
    left.offsetX === right.offsetX &&
    left.offsetY === right.offsetY &&
    left.fallbackDocX === right.fallbackDocX &&
    left.fallbackDocY === right.fallbackDocY &&
    left.fitPadding === right.fitPadding
  );
}

function sameInkPoints(left: readonly InkPoint[], right: readonly InkPoint[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const pointA = left[index]!;
    const pointB = right[index]!;
    if (pointA[0] !== pointB[0] || pointA[1] !== pointB[1] || pointA[2] !== pointB[2]) {
      return false;
    }
  }
  return true;
}

function sameInkShape(left: InkShape, right: InkShape): boolean {
  if (left === right) return true;
  if (
    left.kind !== right.kind ||
    left.id !== right.id ||
    left.seed !== right.seed ||
    !sameMembership(left, right) ||
    left.markId !== right.markId ||
    left.cardId !== right.cardId ||
    left.rotation !== right.rotation ||
    left.color !== right.color ||
    left.strokeWidth !== right.strokeWidth ||
    left.opacity !== right.opacity ||
    !sameSectionAnchor(left.sectionAnchor, right.sectionAnchor)
  ) {
    return false;
  }
  if (left.kind === "stroke" && right.kind === "stroke") {
    return left.highlighter === right.highlighter && left.size === right.size && sameInkPoints(left.points, right.points);
  }
  if (left.kind === "text" && right.kind === "text") {
    return (
      left.x === right.x &&
      left.y === right.y &&
      left.text === right.text &&
      left.size === right.size &&
      sameTextStyle(left, right)
    );
  }
  if ("x1" in left && "x1" in right) {
    return (
      left.x1 === right.x1 &&
      left.y1 === right.y1 &&
      left.x2 === right.x2 &&
      left.y2 === right.y2 &&
      left.label === right.label &&
      sameTextStyle(left, right) && sameLineStyle(left, right) &&
      left.fillStyle === right.fillStyle &&
      left.routing === right.routing &&
      left.strokeStyle === right.strokeStyle &&
      sameOptionalPoint(left.curve, right.curve) &&
      sameBinding(left.startBinding, right.startBinding) &&
      sameBinding(left.endBinding, right.endBinding)
    );
  }
  return false;
}

function samePrimitive(left: AgentPrimitive, right: AgentPrimitive): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.kind === right.kind &&
      left.x === right.x &&
      left.y === right.y &&
      left.w === right.w &&
      left.h === right.h &&
      left.color === right.color &&
      left.text === right.text &&
      left.strokeStyle === right.strokeStyle &&
      left.routing === right.routing &&
      left.fillStyle === right.fillStyle &&
      sameTextStyle(left, right) && sameLineStyle(left, right))
  );
}
