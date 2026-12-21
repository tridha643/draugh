import type { AgentPrimitive, Board, Bounds, Edge, InkShape, LineRange, Mark, MarkElement, MarkNoteData, MarkTargetRef, MarkTone, Point } from "../types";
import { MARK_TONES } from "../types";
import { edgeGeometry, noteAnchor, noteLeader } from "./bindings";
import { pointInPolygon } from "./interaction";
import { intersects, isLineShape, lineEndpoints, shapeBounds, type RigLineShape } from "./rigging";

/** Sticky-note width in world units; Tab spawns the next note one width + `NOTE_GAP` to the right. */
export const NOTE_W = 208;
export const NOTE_GAP = 16;
/** Height of a one-line sticky note; the footprint a fresh note claims when it looks for a free spot. */
export const NOTE_H = 72;
/** How far down a new note may be nudged before it gives up and lands where it was aimed. */
const NUDGE_STEPS = 24;
/** Leader lands on the note header's vertical center. */
const LEADER_DROP = 14;
/** Notes from the legacy `MarkDraft` path carry an empty target box; they sit just right of the card. */
const LEGACY_DX = 32;

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

export const isTone = (v: unknown): v is MarkTone => MARK_TONES.includes(v as MarkTone);

/** `localStorage` key of the paper tone new sticky notes start with. */
export const NOTE_TONE_KEY = "desk.note.tone";

/** The remembered default sticky-note tone; `default` when unset, unknown, or storage is blocked. */
export function loadNoteTone(storage: Pick<Storage, "getItem"> | null = safeStorage()): MarkTone {
  try {
    const v = storage?.getItem(NOTE_TONE_KEY);
    return isTone(v) ? v : "default";
  } catch {
    return "default";
  }
}

export function saveNoteTone(tone: MarkTone, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(NOTE_TONE_KEY, tone);
  } catch {
    /* private mode: the tone just won't persist */
  }
}

/** `localStorage` key of the note texts this browser last sent to an agent on `boardId`. */
export const sentTextsKey = (boardId: string): string => `desk.sent.${boardId}`;

/** Mark id → the note text last sent; empty when unset, malformed, or storage is blocked. */
export function loadSentTexts(boardId: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): ReadonlyMap<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(sentTextsKey(boardId)) ?? "{}");
    const entries = parsed !== null && !Array.isArray(parsed) ? Object.entries(parsed ?? {}) : [];
    return new Map(entries.flatMap(([id, text]) => (isText(text) ? [[id, text] as const] : [])));
  } catch {
    return new Map();
  }
}

export function saveSentTexts(boardId: string, sent: ReadonlyMap<string, string>, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(sentTextsKey(boardId), JSON.stringify(Object.fromEntries(sent)));
  } catch {
    /* private mode: the edited-since-sent hint just won't survive a reload */
  }
}

const isText = (v: unknown): v is string => typeof v === "string";

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** How an edit ended: focus left (`blur`), Tab (save and spawn the next note), an explicit save, or Escape (`cancel`). */
export type NoteCommitVia = "blur" | "tab" | "save" | "cancel";

interface NoteKey {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
}

/**
 * What a key does inside a sticky note: Enter and Cmd/Ctrl+Enter save (Shift+Enter is a newline), Tab saves and
 * spawns the next note, Escape cancels the edit.
 */
export function noteKeyAction(e: NoteKey): Exclude<NoteCommitVia, "blur"> | null {
  if (e.isComposing) return null;
  if (e.key === "Escape") return "cancel";
  if (e.key === "Tab" && !e.shiftKey) return "tab";
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) return "save";
  return null;
}

/** What ending an edit leaves behind: the note with `text`, or no note at all. */
export type NoteEditOutcome = { readonly kind: "keep"; readonly text: string } | { readonly kind: "discard" };

/**
 * Escape restores the last committed text, and discards a note born in this session that never had any. An empty
 * unsaved note goes on an explicit save or Tab; on blur it goes only if nothing was ever typed into it, so a stray
 * click never eats a draft. A note the server held before this session (a red-pen mark's margin note) is never discarded.
 */
export function noteEditOutcome(e: {
  readonly via: NoteCommitVia;
  /** Trimmed textarea value. */
  readonly text: string;
  /** Text of the last commit. */
  readonly committed: string;
  /** The server already holds this note. */
  readonly saved: boolean;
  /** Created as a sticky note in this browser session. */
  readonly fresh: boolean;
  /** The human typed into the note at some point. */
  readonly touched: boolean;
}): NoteEditOutcome {
  if (e.via === "cancel") return e.committed || !e.fresh ? { kind: "keep", text: e.committed } : { kind: "discard" };
  if (e.text || e.saved) return { kind: "keep", text: e.text };
  return e.via === "blur" && e.touched ? { kind: "keep", text: "" } : { kind: "discard" };
}

/** Where a human note stands with the agent: never sent, sent as it reads now, or changed since it was sent. */
export type NoteSendState = "draft" | "sent" | "edited";

/** `sentText` is the text this browser last sent; without it a submitted note reads as `sent`. */
export function noteSendState(mark: Pick<Mark, "submittedAt" | "note">, sentText: string | undefined): NoteSendState {
  if (!mark.submittedAt) return "draft";
  return sentText !== undefined && sentText.trim() !== (mark.note?.text ?? "").trim() ? "edited" : "sent";
}

/** A note id minted in the browser; the server has not confirmed the note yet. */
export const isLocalNoteId = (id: string): boolean => id.startsWith("local-");

/** What one Send submits: every unsent draft on the board, the named server marks, or nothing. */
export type SubmitScope = { readonly kind: "all" } | { readonly kind: "marks"; readonly ids: readonly string[] } | { readonly kind: "none" };

/**
 * A per-note send names its marks, and names that have no server id yet are dropped. A request left with no ids is
 * `none`: it must never widen to the whole board, which is what an absent `markIds` means on the wire.
 */
export function submitScope(requested: readonly string[] | undefined, marks: readonly Mark[]): SubmitScope {
  if (requested === undefined) return { kind: "all" };
  const ids = new Set<string>();
  for (const key of requested) {
    const mark = findNote(marks, key);
    if (mark?.status === "open" && mark.authorKind !== "agent" && !isLocalNoteId(mark.id)) ids.add(mark.id);
  }
  return ids.size > 0 ? { kind: "marks", ids: [...ids] } : { kind: "none" };
}

/** `tone` field for a fresh note: absent for the default paper, so old boards and new ones read the same. */
export const toneField = (tone: MarkTone | undefined): { tone?: MarkTone } => (tone && tone !== "default" ? { tone } : {});

/** Stable identity of a note: its pre-POST local id survives the server id swap as `clientKey`. */
export const noteKey = (m: Pick<Mark, "id" | "clientKey">): string => m.clientKey ?? m.id;

/** The current mark behind a stable note key (or a plain id). */
export const findNote = <M extends Pick<Mark, "id" | "clientKey">>(marks: readonly M[], key: string): M | undefined =>
  marks.find((m) => noteKey(m) === key || m.id === key);

/** The canvas object a note pins to: its `targetRef`, else its card, else `null` for a free-floating note. */
export const markRef = (mark: Pick<Mark, "cardId" | "targetRef">): MarkTargetRef | null =>
  mark.targetRef ?? (mark.cardId === null ? null : { kind: "card", id: mark.cardId });

/** World bounds of the object a ref names, or `null` once it is gone. */
export type TargetLookup = (ref: MarkTargetRef) => Bounds | null;

/** The parts of a board sticky notes can pin to. */
export type TargetBoard = Pick<Board, "cards" | "ink" | "frames" | "edges"> & { readonly primitives?: readonly AgentPrimitive[] };

const EMPTY_BOUNDS: Bounds = { x: 0, y: 0, w: 0, h: 0 };

/** An agent primitive's box; lines and arrows may run up or left, so `w` / `h` can be negative on the wire. */
export const primitiveBounds = (p: Pick<AgentPrimitive, "x" | "y" | "w" | "h">): Bounds => ({
  x: Math.min(p.x, p.x + p.w),
  y: Math.min(p.y, p.y + p.h),
  w: Math.abs(p.w),
  h: Math.abs(p.h),
});

/** Index only the requested kind, and compute geometry only for objects with notes. */
function boundsById<T extends { readonly id: string }>(
  items: readonly T[],
  bounds: (item: T) => Bounds | null,
): (id: string) => Bounds | null {
  let index: Map<string, T> | undefined;
  const cache = new Map<string, Bounds>();
  return (id) => {
    const prior = cache.get(id);
    if (prior) return prior;
    if (!index) {
      index = new Map();
      for (const item of items) index.set(item.id, item);
    }
    const item = index.get(id);
    const box = item ? bounds(item) : null;
    if (box) cache.set(id, box);
    return box;
  };
}

export function targetLookup(board: TargetBoard): TargetLookup {
  const card = boundsById(board.cards, (c) => c.frame);
  const targets = {
    card,
    frame: boundsById(board.frames, ({ x, y, w, h }) => ({ x, y, w, h })),
    primitive: boundsById(board.primitives ?? [], primitiveBounds),
    // Leader lines start at the arrowhead or the edge midpoint.
    shape: boundsById(board.ink, (s) =>
      isLineShape(s) && s.kind === "arrow" ? { ...EMPTY_BOUNDS, ...lineEndpoints(s).end } : shapeBounds(s),
    ),
    edge: boundsById(board.edges, (e) => {
      const from = card(e.from);
      const to = card(e.to);
      return from && to ? { ...EMPTY_BOUNDS, ...edgeGeometry(from, to, e).mid } : null;
    }),
  };
  return (ref) => targets[ref.kind](ref.id);
}

export const targetBoundsOf = (board: TargetBoard, ref: MarkTargetRef): Bounds | null => targetLookup(board)(ref);

/** Bounds of the object a note pins to, or `null` for a free-floating note or a vanished target. */
export function noteTargetBounds(mark: Pick<Mark, "cardId" | "targetRef">, targets: TargetLookup): Bounds | null {
  const ref = markRef(mark);
  return ref ? targets(ref) : null;
}

/**
 * World top-left of a note: anchored notes ride their object's top-right corner; free-floating notes, and notes
 * whose object is gone, read `dx` / `dy` as a world position so a note never disappears.
 */
export function notePosition(mark: Pick<Mark, "cardId" | "targetRef" | "note">, targets: TargetLookup): Point | null {
  if (!mark.note) return null;
  const box = noteTargetBounds(mark, targets);
  return box ? noteAnchor(box, mark.note) : { x: mark.note.dx, y: mark.note.dy };
}

/** World box of every open sticky note, keyed by its stable `noteKey`. */
export function openNoteBoxes(marks: readonly Mark[], targets: TargetLookup): { readonly key: string; readonly box: Bounds }[] {
  return marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, targets);
    return at ? [{ key: noteKey(m), box: { ...at, ...noteSizeOf(m.note) } }] : [];
  });
}

/** Keys of the open notes a marquee rect touches. */
export function notesInRect(notes: ReturnType<typeof openNoteBoxes>, rect: Bounds): string[] {
  const keys: string[] = [];
  for (const note of notes) if (intersects(note.box, rect)) keys.push(note.key);
  return keys;
}

/** Keys of the open notes whose center falls inside a lasso polygon. */
export function notesInLasso(marks: readonly Mark[], targets: TargetLookup, poly: readonly Point[]): string[] {
  if (poly.length < 3) return [];
  return openNoteBoxes(marks, targets).flatMap((n) => (pointInPolygon({ x: n.box.x + n.box.w / 2, y: n.box.y + n.box.h / 2 }, poly) ? [n.key] : []));
}

/**
 * `next` with every note whose object `prev` held but `next` dropped turned free-floating at its current world
 * position, so deleting a card, shape, frame, edge, or primitive never strands or loses a note; `next` itself when none.
 */
export function detachOrphanNotes<B extends TargetBoard & { readonly marks: readonly Mark[] }>(prev: TargetBoard, next: B): B {
  if (prev === next || next.marks.length === 0) return next;
  const cardsSame = prev.cards === next.cards;
  const inkSame = prev.ink === next.ink;
  const framesSame = prev.frames === next.frames;
  const edgesSame = prev.edges === next.edges && cardsSame;
  const primsSame = prev.primitives === next.primitives;
  if (cardsSame && inkSame && framesSame && edgesSame && primsSame) return next;

  let cardIds: Set<string> | undefined;
  let inkIds: Set<string> | undefined;
  let frameIds: Set<string> | undefined;
  let primIds: Set<string> | undefined;
  let edgeById: Map<string, Edge> | undefined;
  let before: TargetLookup | undefined;

  const hasCard = (id: string): boolean => {
    if (!cardIds) {
      cardIds = new Set();
      for (const c of next.cards) cardIds.add(c.id);
    }
    return cardIds.has(id);
  };

  const hasTarget = (ref: MarkTargetRef): boolean => {
    switch (ref.kind) {
      case "card":
        return cardsSame || hasCard(ref.id);
      case "shape":
        if (inkSame) return true;
        if (!inkIds) {
          inkIds = new Set();
          for (const s of next.ink) inkIds.add(s.id);
        }
        return inkIds.has(ref.id);
      case "frame":
        if (framesSame) return true;
        if (!frameIds) {
          frameIds = new Set();
          for (const f of next.frames) frameIds.add(f.id);
        }
        return frameIds.has(ref.id);
      case "primitive":
        if (primsSame) return true;
        if (!primIds) {
          primIds = new Set();
          for (const p of next.primitives ?? []) primIds.add(p.id);
        }
        return primIds.has(ref.id);
      case "edge": {
        if (edgesSame) return true;
        if (!edgeById) {
          edgeById = new Map();
          for (const e of next.edges) edgeById.set(e.id, e);
        }
        const e = edgeById.get(ref.id);
        return e !== undefined && hasCard(e.from) && hasCard(e.to);
      }
    }
  };

  let out: Mark[] | null = null;
  for (let i = 0; i < next.marks.length; i++) {
    const m = next.marks[i]!;
    if (m.note) {
      const ref = markRef(m);
      if (ref && !hasTarget(ref)) {
        before ??= targetLookup(prev);
        const was = before(ref);
        if (was) {
          if (!out) out = next.marks.slice(0, i);
          out.push({ ...m, cardId: null, targetRef: undefined, note: { ...m.note, ...noteAnchorPoint(was, m.note) } });
          continue;
        }
      }
    }
    if (out) out.push(m);
  }
  return out ? { ...next, marks: out } : next;
}

const noteAnchorPoint = (box: Bounds, note: Pick<MarkNoteData, "dx" | "dy">): { dx: number; dy: number } => {
  const at = noteAnchor(box, note);
  return { dx: at.x, dy: at.y };
};

/** What a drag is carrying: card ids, human ink shape ids, and canvas frame ids. */
export interface DragCarry {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly frames: ReadonlySet<string>;
}

const shifted = (b: Bounds, dx: number, dy: number): Bounds => ({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });

/** The ids a drag carries for one object kind; agent primitives never move with a human drag. */
function carriedIds(kind: MarkTargetRef["kind"], carry: DragCarry): ReadonlySet<string> | null {
  switch (kind) {
    case "card":
      return carry.cards;
    case "shape":
      return carry.ink;
    case "frame":
      return carry.frames;
    default:
      return null;
  }
}

/**
 * How `ref`'s object moves while a drag carries `carry` by `(dx, dy)`: its bounds at that offset, or `null` when the
 * drag leaves it in place. An edge follows either endpoint card along its re-routed curve's midpoint.
 */
export function noteFollower(board: TargetBoard, targets: TargetLookup, ref: MarkTargetRef, carry: DragCarry): ((dx: number, dy: number) => Bounds) | null {
  if (ref.kind === "edge") return edgeFollower(board, targets, ref.id, carry.cards);
  const base = targets(ref);
  return base && carriedIds(ref.kind, carry)?.has(ref.id) ? (dx, dy) => shifted(base, dx, dy) : null;
}

function edgeFollower(board: TargetBoard, targets: TargetLookup, id: string, cards: ReadonlySet<string>): ((dx: number, dy: number) => Bounds) | null {
  const edge = board.edges.find((e) => e.id === id);
  const a = edge ? targets({ kind: "card", id: edge.from }) : null;
  const b = edge ? targets({ kind: "card", id: edge.to }) : null;
  if (!edge || !a || !b || (!cards.has(edge.from) && !cards.has(edge.to))) return null;
  const at = (box: Bounds, card: string, dx: number, dy: number): Bounds => (cards.has(card) ? shifted(box, dx, dy) : box);
  return (dx, dy) => ({ ...EMPTY_BOUNDS, ...edgeGeometry(at(a, edge.from, dx, dy), at(b, edge.to, dx, dy), edge).mid });
}

const boxKey = (b: Bounds | null): string => (b ? `${b.x},${b.y},${b.w},${b.h}` : "");

/** Ids of server-backed open notes whose object moved or resized between `prev` and `next`, so their stored box is stale. */
export function movedTargetNotes(prev: TargetBoard, next: TargetBoard & { readonly marks: readonly Mark[] }): string[] {
  if (!next.marks.length) return [];
  const before = targetLookup(prev);
  const after = targetLookup(next);
  return next.marks.flatMap((m) => {
    const ref = markRef(m);
    if (!ref || !m.note || m.status === "resolved") return [];
    const now = after(ref);
    return now && boxKey(now) !== boxKey(before(ref)) ? [m.id] : [];
  });
}

/** A server copy of a local mark: the reply brings the id and label; the local note keeps its text, pin, React key, and a resolve made meanwhile. */
const adopted = (server: Mark, local: Mark): Mark => ({
  ...server,
  status: local.status === "resolved" ? "resolved" : server.status,
  note: local.note ?? server.note,
  cardId: local.cardId,
  targetRef: local.targetRef,
  clientKey: local.clientKey ?? local.id,
});

/**
 * Replace a locally-created mark with the server's record (new id/label), re-pointing its ink. The local mark is
 * fresher than the reply: the human may still be typing, or its card may have been deleted (detaching it) meanwhile.
 */
export function adoptServerMark(board: Board, localId: string | null, shapeIds: ReadonlySet<string>, mark: Mark): Board {
  const known = board.marks.some((m) => m.id === mark.id);
  const localMark = localId ? board.marks.find((m) => m.id === localId) : undefined;
  let marks = board.marks;
  if (known) {
    if (localId && localMark) {
      marks = board.marks.filter((m) => m.id !== localId).map((m) => (m.id === mark.id ? adopted(m, localMark) : m));
    } else if (localId) {
      const filtered = board.marks.filter((m) => m.id !== localId);
      if (filtered.length !== board.marks.length) marks = filtered;
    }
  } else if (localId) {
    if (localMark) marks = board.marks.map((m) => (m.id === localId ? adopted(mark, m) : m));
  } else {
    marks = [...board.marks, mark];
  }
  let ink: InkShape[] | null = null;
  if (shapeIds.size > 0 || localId !== null) {
    for (let i = 0; i < board.ink.length; i++) {
      const s = board.ink[i]!;
      if ((shapeIds.has(s.id) || (localId && s.markId === localId)) && s.markId !== mark.id) {
        if (!ink) ink = board.ink.slice(0, i);
        ink.push({ ...s, markId: mark.id });
      } else if (ink) {
        ink.push(s);
      }
    }
  }
  if (marks === board.marks && ink === null) return board;
  return { ...board, marks, ink: ink ?? board.ink };
}

/**
 * `after` with the note, pin, and React key of every mark in `pending` taken from `before`. A server event or snapshot
 * that lands while an edit is unsaved or in flight carries the older note, and must not replace the newer local one.
 */
export function keepLocalNotes<B extends { readonly marks: readonly Mark[] }>(before: B, after: B, pending: ReadonlySet<string>): B {
  if (pending.size === 0 || before.marks === after.marks) return after;
  const local = new Map(before.marks.flatMap((m) => (pending.has(m.id) && m.note ? [[m.id, m] as const] : [])));
  let changed = false;
  const marks = after.marks.map((m) => {
    const mine = local.get(m.id);
    if (!mine || m.note === mine.note) return m;
    changed = true;
    return { ...m, note: mine.note, cardId: mine.cardId, targetRef: mine.targetRef };
  });
  return changed ? { ...after, marks } : after;
}

/** `tone` on every open note in `keys`, as one undoable commit; `board` itself when nothing changes. */
export function toneNotes<B extends { readonly marks: readonly Mark[] }>(board: B, keys: ReadonlySet<string>, tone: MarkTone): B {
  let changed = false;
  const marks = board.marks.map((m) => {
    if (!m.note || m.status === "resolved" || !keys.has(noteKey(m)) || (m.note.tone ?? "default") === tone) return m;
    changed = true;
    return { ...m, note: { ...m.note, tone } };
  });
  return changed ? { ...board, marks } : board;
}

/** The tone every open note in `keys` shares, or `undefined` when they differ or none match. */
export function sharedNoteTone(marks: readonly Mark[], keys: ReadonlySet<string>): MarkTone | undefined {
  const tones = new Set(marks.flatMap((m) => (m.note && m.status !== "resolved" && keys.has(noteKey(m)) ? [m.note.tone ?? "default"] : [])));
  return tones.size === 1 ? [...tones][0] : undefined;
}

/** Marks a set of notes resolved, so batch delete is one undoable commit; `board` itself when none match. */
export function resolveNotes<B extends { readonly marks: readonly Mark[] }>(board: B, keys: ReadonlySet<string>): B {
  if (keys.size === 0) return board;
  let changed = false;
  const marks = board.marks.map((m) => {
    if (m.status === "resolved" || !keys.has(noteKey(m))) return m;
    changed = true;
    return { ...m, status: "resolved" as const };
  });
  return changed ? { ...board, marks } : board;
}

/** `dx`/`dy` that put a note at world point `p`: relative to its object's top-right corner when anchored, absolute when free. */
export function noteOffsetAt(box: Bounds | null, p: Point): { dx: number; dy: number } {
  return box ? { dx: p.x - (box.x + box.w), dy: p.y - box.y } : { dx: p.x, dy: p.y };
}

/**
 * Soft cubic leader from the anchored object's edge (or an arrow tip / edge midpoint) to the note's nearest edge:
 * left header edge when the note is to the right, right header edge when to the left, top/bottom when stacked vertically.
 */
export function leaderPath(box: Bounds, note: Pick<MarkNoteData, "dx" | "dy" | "w" | "h">): string {
  const { from, to } = noteLeader(box, note);
  const { w, h } = noteSizeOf(note);
  if (to.x >= box.x + box.w) {
    const end = { x: to.x, y: to.y + LEADER_DROP };
    const mx = (from.x + end.x) / 2;
    return `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(mx)} ${fmt(from.y)}, ${fmt(mx)} ${fmt(end.y)}, ${fmt(end.x)} ${fmt(end.y)}`;
  }
  if (to.x + w <= box.x) {
    const startY = clamp(to.y + LEADER_DROP, box.y, box.y + box.h);
    const start = { x: box.x, y: startY };
    const end = { x: to.x + w, y: to.y + LEADER_DROP };
    const mx = (start.x + end.x) / 2;
    return `M ${fmt(start.x)} ${fmt(start.y)} C ${fmt(mx)} ${fmt(start.y)}, ${fmt(mx)} ${fmt(end.y)}, ${fmt(end.x)} ${fmt(end.y)}`;
  }
  const endY = to.y >= from.y ? to.y : to.y + h;
  const end = { x: clamp(from.x, to.x + LEADER_DROP, to.x + w - LEADER_DROP), y: endY };
  const my = (from.y + end.y) / 2;
  return `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(from.x)} ${fmt(my)}, ${fmt(end.x)} ${fmt(my)}, ${fmt(end.x)} ${fmt(end.y)}`;
}

/**
 * Ideal world top-left for a sticky note dropped onto an arrow: placed right past the arrowhead tip in the
 * direction the arrow points (left, right, above, or below), nudged clear of cards and other notes.
 */
export function arrowNoteSpot(arrow: RigLineShape, taken: readonly Bounds[], gap = 24): Point {
  const { start, end } = lineEndpoints(arrow);
  const vx = end.x - start.x;
  const vy = end.y - start.y;
  let raw: Point;
  if (Math.abs(vx) >= Math.abs(vy) * 0.5) {
    raw = vx < 0 ? { x: end.x - NOTE_W - gap, y: end.y - LEADER_DROP } : { x: end.x + gap, y: end.y - LEADER_DROP };
  } else {
    raw = vy < 0 ? { x: end.x - NOTE_W / 2, y: end.y - NOTE_H - gap } : { x: end.x - NOTE_W / 2, y: end.y + gap };
  }
  return clearNoteSpot(raw, taken);
}

/** Drag-to-resize bounds in world units; the server's `NoteSize` schema enforces the same box. */
export const NOTE_MIN = { w: 140, h: 64 } as const;
export const NOTE_MAX = { w: 720, h: 900 } as const;

export interface NoteSize {
  readonly w: number;
  readonly h: number;
}

/** Which edge a resize handle drags: right, bottom, or the bottom-right corner. */
export type NoteResizeEdge = "e" | "s" | "se";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Rounded to whole world units and held inside `NOTE_MIN`..`NOTE_MAX`. */
export const clampNoteSize = (size: NoteSize): NoteSize => ({
  w: Math.round(clamp(size.w, NOTE_MIN.w, NOTE_MAX.w)),
  h: Math.round(clamp(size.h, NOTE_MIN.h, NOTE_MAX.h)),
});

/** Size after dragging `edge` by a world-space delta from `start`; the `e` handle keeps height, `s` keeps width. */
export function resizeNote(start: NoteSize, edge: NoteResizeEdge, delta: Point): NoteSize {
  const w = edge === "s" ? start.w : start.w + delta.x;
  const h = edge === "e" ? start.h : start.h + delta.y;
  return clampNoteSize({ w, h });
}

/** Footprint of a note: its manual size, else the default width and one-line height. */
export const noteSizeOf = (note: Pick<MarkNoteData, "w" | "h"> | undefined): NoteSize => ({ w: note?.w ?? NOTE_W, h: note?.h ?? NOTE_H });

/** `w` / `h` fields for a note: present only after a manual resize. */
export const noteSizeField = (size: NoteSize | null): { w?: number; h?: number } => (size ? { w: size.w, h: size.h } : {});

/** Wire form of a note's manual size (`noteSize`), or `null` when it has none. */
export const noteSizeWire = (note: Pick<MarkNoteData, "w" | "h">): NoteSize | null =>
  note.w === undefined || note.h === undefined ? null : { w: note.w, h: note.h };

/** Where Tab drops the next sticky note: aligned to the top edge, `NOTE_GAP` right of this one (`width` wide). */
export const nextNotePosition = (at: Point, width: number = NOTE_W): Point => ({ x: at.x + width + NOTE_GAP, y: at.y });

const noteBox = (at: Point): Bounds => ({ x: at.x, y: at.y, w: NOTE_W, h: NOTE_H });
const touches = (a: Bounds, b: Bounds): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const isClear = (at: Point, taken: readonly Bounds[]): boolean => !taken.some((t) => touches(noteBox(at), t));

/** `at`, or the first spot straight below it (one note + `NOTE_GAP` per step) where a new note covers nothing in `taken`. */
export function clearNoteSpot(at: Point, taken: readonly Bounds[]): Point {
  for (let i = 0; i <= NUDGE_STEPS; i++) {
    const spot = { x: at.x, y: at.y + i * (NOTE_H + NOTE_GAP) };
    if (isClear(spot, taken)) return spot;
  }
  return at;
}

/**
 * Where Tab drops the next note: right of the current one when that slot is free, else in the first free
 * spot below it. `height` is the current note's real height, which grows with its text; `width` is its
 * manual width, so a widened note never gets overlapped.
 */
export function tabNoteSpot(at: Point, height: number, taken: readonly Bounds[], width: number = NOTE_W): Point {
  const right = nextNotePosition(at, width);
  return isClear(right, taken) ? right : clearNoteSpot({ x: at.x, y: at.y + Math.max(NOTE_H, height) + NOTE_GAP }, taken);
}

export interface NoteWireTarget {
  readonly cardId: string | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly element?: MarkElement;
  /** Set for every non-card object; card notes keep the older `cardId`-only shape. */
  readonly ref?: MarkTargetRef;
}

/**
 * `anchor` + `target` for `POST /v1/marks` / `PATCH /v1/marks/:id`. Anchored notes send their object's bounds as the
 * target box, so `noteOffsetFromWire` recovers the relative offset after a reload; a note whose object is gone goes
 * out free-floating.
 */
export function noteWire(mark: Pick<Mark, "cardId" | "targetRef" | "note" | "element">, box: Bounds | null): { anchor: Point; target: NoteWireTarget } {
  const note = mark.note ?? { dx: 0, dy: 0 };
  const ref = markRef(mark);
  if (ref && box) {
    const element = mark.element ? { element: mark.element } : {};
    const pin = ref.kind === "card" ? { cardId: ref.id } : { cardId: null, ref };
    return { anchor: noteAnchor(box, note), target: { x: box.x, y: box.y, w: box.w, h: box.h, ...element, ...pin } };
  }
  const anchor = { x: note.dx, y: note.dy };
  return { anchor, target: { cardId: null, ...anchor, w: 0, h: 0 } };
}

/** Inverse of `noteWire`: the client-side `dx`/`dy` for a server mark's `anchor` + `target`, given the object it pins to. */
export function noteOffsetFromWire(ref: MarkTargetRef | null, anchor: Point, target: Omit<NoteWireTarget, "cardId">): { dx: number; dy: number } {
  if (ref === null) return { dx: anchor.x, dy: anchor.y };
  if (ref.kind === "card" && target.w === 0 && target.h === 0) return { dx: LEGACY_DX, dy: 0 };
  return { dx: anchor.x - (target.x + target.w), dy: anchor.y - target.y };
}

/** Agent-note badge: `codex` from `codex@vps-1`, or `agent` when the author is unknown. */
export function agentBadge(author: string | undefined): string {
  return author?.split("@")[0] || "agent";
}

/** `<button.btn-primary>` from a picked selector's last step, without `:nth-of-type` or CSS escapes. */
/** Compact review-line badge: `L12–L24`, or `L7` for a single line. */
export function lineRangeLabel({ start, end }: LineRange): string {
  return start === end ? `L${start}` : `L${start}–L${end}`;
}

export function elementBadge(selector: string): string {
  const last = selector.split(">").at(-1)?.trim() ?? selector;
  return `<${last.replace(/:nth-of-type\(\d+\)/g, "").replace(/\\(.)/g, "$1")}>`;
}

/**
 * What "Copy for agent" puts on the clipboard: the mark id, the card (title and id) or other target, the picked
 * element if any, and the note text, so an agent handed the block alone can find and act on the mark.
 */
export function agentPasteBlock(mark: Pick<Mark, "id" | "cardId" | "targetRef" | "note" | "element">, cardTitle: string | null, cardRev?: number): string {
  const ref = markRef(mark);
  const target = ref ? `Target: ${ref.kind} ${ref.id}` : "Target: free-floating note";
  const where = mark.cardId === null ? target : `Card: ${cardTitle ?? mark.cardId} (card id: ${mark.cardId})`;
  const el = mark.element;
  const snippet = el?.textSnippet ? ` — “${el.textSnippet}”` : "";
  const lines = [`Draugh mark ${mark.id}`, where];
  if (el) lines.push(`Element: ${el.selector}${snippet}`);
  if (el?.view) {
    const { rev, props } = el.view;
    lines.push(`Picked at v${rev}${cardRev !== undefined && cardRev !== rev ? `, now v${cardRev}` : ""}`);
    if (Object.keys(props).length) lines.push(`Visible props at v${rev}: ${JSON.stringify(props)}`);
  }
  lines.push(`Note:\n${(mark.note?.text ?? "").trim()}`);
  return lines.join("\n");
}
