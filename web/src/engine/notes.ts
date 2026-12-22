import type { AgentPrimitive, Board, Edge, InkShape, LineRange, Mark, MarkElement, MarkNoteData, MarkTargetRef } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { MARK_TONES, NOTE_BOX, NOTE_SIZE_BOUNDS, type MarkTone } from "../../../src/domain/board-values";
import { edgeGeometry, noteAnchor, noteLeader } from "./bindings";
import { pointInPolygon } from "./interaction";
import { boundsIntersect, isLineShape, lineEndpoints, inkShapeBounds, type RigLineShape } from "./riggingGeometry";

export const NOTE_W = NOTE_BOX.w;
export const NOTE_GAP = 16;
export const NOTE_H = NOTE_BOX.h;
const NUDGE_STEPS = 24;
const LEADER_DROP = 14;
const LEGACY_DX = 32;

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

export const isTone = (v: unknown): v is MarkTone => MARK_TONES.includes(v as MarkTone);

export const NOTE_TONE_KEY = "desk.note.tone";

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
  } catch {}
}

export const sentTextsKey = (boardId: string): string => `desk.sent.${boardId}`;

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
  } catch {}
}

const isText = (v: unknown): v is string => typeof v === "string";

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export type NoteCommitVia = "blur" | "tab" | "save" | "cancel";

interface NoteKey {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
}

export function noteKeyAction(e: NoteKey): Exclude<NoteCommitVia, "blur"> | null {
  if (e.isComposing) return null;
  if (e.key === "Escape") return "cancel";
  if (e.key === "Tab" && !e.shiftKey) return "tab";
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) return "save";
  return null;
}

export type NoteEditOutcome = { readonly kind: "keep"; readonly text: string } | { readonly kind: "discard" };

export function noteEditOutcome(e: {
  readonly via: NoteCommitVia;
  readonly text: string;
  readonly committed: string;
  readonly saved: boolean;
  readonly fresh: boolean;
  readonly touched: boolean;
}): NoteEditOutcome {
  if (e.via === "cancel") return e.committed || !e.fresh ? { kind: "keep", text: e.committed } : { kind: "discard" };
  if (e.text || e.saved) return { kind: "keep", text: e.text };
  return e.via === "blur" && e.touched ? { kind: "keep", text: "" } : { kind: "discard" };
}

export type NoteSendState = "draft" | "sent" | "edited";

export function noteSendState(mark: Pick<Mark, "submittedAt" | "note">, sentText: string | undefined): NoteSendState {
  if (!mark.submittedAt) return "draft";
  return sentText !== undefined && sentText.trim() !== (mark.note?.text ?? "").trim() ? "edited" : "sent";
}

export const isLocalNoteId = (id: string): boolean => id.startsWith("local-");

export type SubmitScope = { readonly kind: "all" } | { readonly kind: "marks"; readonly ids: readonly string[] } | { readonly kind: "none" };

export function submitScope(requested: readonly string[] | undefined, marks: readonly Mark[]): SubmitScope {
  if (requested === undefined) return { kind: "all" };
  const ids = new Set<string>();
  for (const key of requested) {
    const mark = findNote(marks, key);
    if (mark?.status === "open" && mark.authorKind !== "agent" && !isLocalNoteId(mark.id)) ids.add(mark.id);
  }
  return ids.size > 0 ? { kind: "marks", ids: [...ids] } : { kind: "none" };
}

export const toneField = (tone: MarkTone | undefined): { tone?: MarkTone } => (tone && tone !== "default" ? { tone } : {});

export const noteKey = (m: Pick<Mark, "id" | "clientKey">): string => m.clientKey ?? m.id;

export const findNote = <M extends Pick<Mark, "id" | "clientKey">>(marks: readonly M[], key: string): M | undefined =>
  marks.find((m) => noteKey(m) === key || m.id === key);

export const markRef = (mark: Pick<Mark, "cardId" | "targetRef">): MarkTargetRef | null =>
  mark.targetRef ?? (mark.cardId === null ? null : { kind: "card", id: mark.cardId });

export type TargetLookup = (ref: MarkTargetRef) => Bounds | null;

export type TargetBoard = Pick<Board, "cards" | "ink" | "frames" | "edges"> & { readonly primitives?: readonly AgentPrimitive[] };

const EMPTY_BOUNDS: Bounds = { x: 0, y: 0, w: 0, h: 0 };

export const primitiveBounds = (p: Pick<AgentPrimitive, "x" | "y" | "w" | "h">): Bounds => ({
  x: Math.min(p.x, p.x + p.w),
  y: Math.min(p.y, p.y + p.h),
  w: Math.abs(p.w),
  h: Math.abs(p.h),
});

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
    shape: boundsById(board.ink, (s) =>
      isLineShape(s) && s.kind === "arrow" ? { ...EMPTY_BOUNDS, ...lineEndpoints(s).end } : inkShapeBounds(s),
    ),
    edge: boundsById(board.edges, (e) => {
      const from = card(e.from);
      const to = card(e.to);
      return from && to ? { ...EMPTY_BOUNDS, ...edgeGeometry(from, to, e).mid } : null;
    }),
  };
  return (ref) => targets[ref.kind](ref.id);
}

export function noteTargetBounds(mark: Pick<Mark, "cardId" | "targetRef">, targets: TargetLookup): Bounds | null {
  const ref = markRef(mark);
  return ref ? targets(ref) : null;
}

export function notePosition(mark: Pick<Mark, "cardId" | "targetRef" | "note">, targets: TargetLookup): Point | null {
  if (!mark.note) return null;
  const box = noteTargetBounds(mark, targets);
  return box ? noteAnchor(box, mark.note) : { x: mark.note.dx, y: mark.note.dy };
}

export function openNoteBoxes(marks: readonly Mark[], targets: TargetLookup): { readonly key: string; readonly box: Bounds }[] {
  return marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, targets);
    return at ? [{ key: noteKey(m), box: { ...at, ...noteSizeOf(m.note) } }] : [];
  });
}

export function notesInRect(notes: ReturnType<typeof openNoteBoxes>, rect: Bounds): string[] {
  const keys: string[] = [];
  for (const note of notes) if (boundsIntersect(note.box, rect)) keys.push(note.key);
  return keys;
}

export function notesInLasso(marks: readonly Mark[], targets: TargetLookup, poly: readonly Point[]): string[] {
  if (poly.length < 3) return [];
  return openNoteBoxes(marks, targets).flatMap((n) => (pointInPolygon({ x: n.box.x + n.box.w / 2, y: n.box.y + n.box.h / 2 }, poly) ? [n.key] : []));
}

function lazyIds(items: readonly { readonly id: string }[]): (id: string) => boolean {
  let ids: Set<string> | undefined;
  return (id) => {
    ids ??= new Set(items.map((item) => item.id));
    return ids.has(id);
  };
}

type TargetPresence = Record<MarkTargetRef["kind"], (id: string) => boolean>;

const always = (): boolean => true;

function targetPresence(prev: TargetBoard, next: TargetBoard): TargetPresence {
  const cardsSame = prev.cards === next.cards;
  const hasCard = lazyIds(next.cards);
  let edgeById: Map<string, Edge> | undefined;
  const hasEdge = (id: string): boolean => {
    edgeById ??= new Map(next.edges.map((e) => [e.id, e]));
    const edge = edgeById.get(id);
    return edge !== undefined && hasCard(edge.from) && hasCard(edge.to);
  };
  return {
    card: cardsSame ? always : hasCard,
    shape: prev.ink === next.ink ? always : lazyIds(next.ink),
    frame: prev.frames === next.frames ? always : lazyIds(next.frames),
    primitive: prev.primitives === next.primitives ? always : lazyIds(next.primitives ?? []),
    edge: prev.edges === next.edges && cardsSame ? always : hasEdge,
  };
}

export function detachOrphanNotes<B extends TargetBoard & { readonly marks: readonly Mark[] }>(prev: TargetBoard, next: B): B {
  if (prev === next || next.marks.length === 0) return next;
  const has = targetPresence(prev, next);

  let before: TargetLookup | undefined;
  const marks = next.marks.map((m) => {
    const ref = m.note ? markRef(m) : null;
    if (!m.note || !ref || has[ref.kind](ref.id)) return m;
    before ??= targetLookup(prev);
    const was = before(ref);
    return was ? { ...m, cardId: null, targetRef: undefined, note: { ...m.note, ...noteAnchorPoint(was, m.note) } } : m;
  });
  return marks.every((m, i) => m === next.marks[i]) ? next : { ...next, marks };
}

const noteAnchorPoint = (box: Bounds, note: Pick<MarkNoteData, "dx" | "dy">): { dx: number; dy: number } => {
  const at = noteAnchor(box, note);
  return { dx: at.x, dy: at.y };
};

export interface DragCarry {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly frames: ReadonlySet<string>;
}

const shifted = (b: Bounds, dx: number, dy: number): Bounds => ({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });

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

const adopted = (server: Mark, local: Mark): Mark => ({
  ...server,
  status: local.status === "resolved" ? "resolved" : server.status,
  note: local.note ?? server.note,
  cardId: local.cardId,
  targetRef: local.targetRef,
  clientKey: local.clientKey ?? local.id,
});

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

export function toneNotes<B extends { readonly marks: readonly Mark[] }>(board: B, keys: ReadonlySet<string>, tone: MarkTone): B {
  let changed = false;
  const marks = board.marks.map((m) => {
    if (!m.note || m.status === "resolved" || !keys.has(noteKey(m)) || (m.note.tone ?? "default") === tone) return m;
    changed = true;
    return { ...m, note: { ...m.note, tone } };
  });
  return changed ? { ...board, marks } : board;
}

export function sharedNoteTone(marks: readonly Mark[], keys: ReadonlySet<string>): MarkTone | undefined {
  const tones = new Set(marks.flatMap((m) => (m.note && m.status !== "resolved" && keys.has(noteKey(m)) ? [m.note.tone ?? "default"] : [])));
  return tones.size === 1 ? [...tones][0] : undefined;
}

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

export function noteOffsetAt(box: Bounds | null, p: Point): { dx: number; dy: number } {
  return box ? { dx: p.x - (box.x + box.w), dy: p.y - box.y } : { dx: p.x, dy: p.y };
}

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

export const NOTE_MIN = { w: NOTE_SIZE_BOUNDS.w.minimum, h: NOTE_SIZE_BOUNDS.h.minimum } as const;
export const NOTE_MAX = { w: NOTE_SIZE_BOUNDS.w.maximum, h: NOTE_SIZE_BOUNDS.h.maximum } as const;

export interface NoteSize {
  readonly w: number;
  readonly h: number;
}

export type NoteResizeEdge = "e" | "s" | "se";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export const clampNoteSize = (size: NoteSize): NoteSize => ({
  w: Math.round(clamp(size.w, NOTE_MIN.w, NOTE_MAX.w)),
  h: Math.round(clamp(size.h, NOTE_MIN.h, NOTE_MAX.h)),
});

export function resizeNote(start: NoteSize, edge: NoteResizeEdge, delta: Point): NoteSize {
  const w = edge === "s" ? start.w : start.w + delta.x;
  const h = edge === "e" ? start.h : start.h + delta.y;
  return clampNoteSize({ w, h });
}

export const noteSizeOf = (note: Pick<MarkNoteData, "w" | "h"> | undefined): NoteSize => ({ w: note?.w ?? NOTE_W, h: note?.h ?? NOTE_H });

export const noteSizeField = (size: NoteSize | null): { w?: number; h?: number } => (size ? { w: size.w, h: size.h } : {});

export const noteSizeWire = (note: Pick<MarkNoteData, "w" | "h">): NoteSize | null =>
  note.w === undefined || note.h === undefined ? null : { w: note.w, h: note.h };

export const nextNotePosition = (at: Point, width: number = NOTE_W): Point => ({ x: at.x + width + NOTE_GAP, y: at.y });

const noteBox = (at: Point): Bounds => ({ x: at.x, y: at.y, w: NOTE_W, h: NOTE_H });
const touches = (a: Bounds, b: Bounds): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const isClear = (at: Point, taken: readonly Bounds[]): boolean => !taken.some((t) => touches(noteBox(at), t));

export function clearNoteSpot(at: Point, taken: readonly Bounds[]): Point {
  for (let i = 0; i <= NUDGE_STEPS; i++) {
    const spot = { x: at.x, y: at.y + i * (NOTE_H + NOTE_GAP) };
    if (isClear(spot, taken)) return spot;
  }
  return at;
}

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
  readonly ref?: MarkTargetRef;
}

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

export function noteOffsetFromWire(ref: MarkTargetRef | null, anchor: Point, target: Omit<NoteWireTarget, "cardId">): { dx: number; dy: number } {
  if (ref === null) return { dx: anchor.x, dy: anchor.y };
  if (ref.kind === "card" && target.w === 0 && target.h === 0) return { dx: LEGACY_DX, dy: 0 };
  return { dx: anchor.x - (target.x + target.w), dy: anchor.y - target.y };
}

export function agentBadge(author: string | undefined): string {
  return author?.split("@")[0] || "agent";
}

export function lineRangeLabel({ start, end }: LineRange): string {
  return start === end ? `L${start}` : `L${start}–L${end}`;
}

export function elementBadge(selector: string): string {
  const last = selector.split(">").at(-1)?.trim() ?? selector;
  return `<${last.replace(/:nth-of-type\(\d+\)/g, "").replace(/\\(.)/g, "$1")}>`;
}

function elementPasteLines({ selector, textSnippet, view }: MarkElement, cardRev: number | undefined): string[] {
  const lines = [`Element: ${selector}${textSnippet ? ` — “${textSnippet}”` : ""}`];
  if (!view) return lines;
  const { rev, props } = view;
  lines.push(`Picked at v${rev}${cardRev !== undefined && cardRev !== rev ? `, now v${cardRev}` : ""}`);
  if (Object.keys(props).length) lines.push(`Visible props at v${rev}: ${JSON.stringify(props)}`);
  return lines;
}

export function agentPasteBlock(mark: Pick<Mark, "id" | "cardId" | "targetRef" | "note" | "element">, cardTitle: string | null, cardRev?: number): string {
  const ref = markRef(mark);
  const target = ref ? `Target: ${ref.kind} ${ref.id}` : "Target: free-floating note";
  const where = mark.cardId === null ? target : `Card: ${cardTitle ?? mark.cardId} (card id: ${mark.cardId})`;
  return [
    `Draugh mark ${mark.id}`,
    where,
    ...(mark.element ? elementPasteLines(mark.element, cardRev) : []),
    `Note:\n${(mark.note?.text ?? "").trim()}`,
  ].join("\n");
}
