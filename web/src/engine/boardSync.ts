import { generateNKeysBetween } from "fractional-indexing";
import type {
  AgentPrimitive,
  AgentPrimitiveKind,
  ArrowStyle,
  Board,
  Bounds,
  Card,
  CardKind,
  ConnectionStatus,
  Edge,
  FillStyle,
  Frame,
  ImageContent,
  InkShape,
  LineRouting,
  Mark,
  MarkElement,
  MarkNoteData,
  MarkStatus,
  Palette,
  XMedia,
  XPost,
  XSnapshot,
} from "../types";
import { PALETTES } from "../types";
import { FALLBACK_BOARD } from "./fallbackBoard";
import { toWireShapes, type RegionMark } from "./generate";
import { isTone, noteOffsetFromWire, noteWire } from "./notes";

export { FALLBACK_BOARD };

const env = import.meta.env as Record<string, string | undefined>;
const API_BASE = env.VITE_DESK_API ?? "";

/** Sandboxed artifact origin (`:4243`). Overridable with VITE_DESK_SANDBOX for tailscale-serve setups. */
export function sandboxOrigin(): string {
  if (env.VITE_DESK_SANDBOX) return env.VITE_DESK_SANDBOX;
  if (typeof location === "undefined") return "";
  return `${location.protocol}//${location.hostname}:4243`;
}

export function sandboxUrl(card: Pick<Card, "id" | "rev" | "url">, palette: Palette, revSha?: string): string {
  const isRemoteBrowser = typeof location !== "undefined" && location.hostname !== "127.0.0.1" && location.hostname !== "localhost";
  const useBrowserOrigin = isRemoteBrowser && (!card.url || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(card.url));
  const base = !useBrowserOrigin && card.url ? card.url : `${sandboxOrigin()}/s/${encodeURIComponent(card.id)}`;
  const params = new URLSearchParams({ palette, rev: revSha ?? String(card.rev) });
  return `${base}${base.includes("?") ? "&" : "?"}${params.toString()}`;
}

export const cardPngUrl = (card: Pick<Card, "id" | "rev" | "pngUrl">): string =>
  card.pngUrl ?? `${API_BASE}/v1/cards/${encodeURIComponent(card.id)}?png=1&rev=${card.rev}`;

// ── wire normalization (boardListView → local Board) ────────────────────────

type Loose = Record<string, unknown>;
const CARD_KINDS: readonly CardKind[] = ["html", "md", "diff", "shader", "x-post", "image"];
const MARK_STATUSES: readonly MarkStatus[] = ["open", "seen", "working", "addressed", "resolved"];

const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);

export const isPalette = (v: unknown): v is Palette => PALETTES.includes(v as Palette);

function toFrame(v: unknown, fallback?: Frame): Frame {
  const f = isObj(v) ? v : {};
  return { x: num(f.x, fallback?.x ?? 0), y: num(f.y, fallback?.y ?? 0), w: num(f.w, fallback?.w ?? 480), h: num(f.h, fallback?.h ?? 320) };
}

const isHttpUrl = (v: unknown): v is string => typeof v === "string" && /^(?:https?:\/\/|\/a\/)/.test(v);

/** `snapshotUrl` must be a same-origin `/a/` asset so a hostile card cannot point the board at another origin. */
function toXSnapshot(v: Loose): XSnapshot | undefined {
  const url = optStr(v.snapshotUrl);
  const width = num(v.snapshotWidth, 0);
  const height = num(v.snapshotHeight, 0);
  return url && /^\/a\/[\w.-]+$/.test(url) && width > 0 && height > 0 ? { url, width, height } : undefined;
}

const isHttpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\//.test(v);

/** Typed media: only https URLs, so a hostile card can never point a `<video>` at a script or data URL. */
function toXMedia(v: unknown): XMedia[] {
  if (!isObj(v) || !isHttpsUrl(v.url)) return [];
  if (v.type === "video") return [{ type: "video", url: v.url, ...(isHttpsUrl(v.poster) ? { poster: v.poster } : {}) }];
  return v.type === "photo" ? [{ type: "photo", url: v.url }] : [];
}

/** First lines of an X Article as plain text: Markdown markers and link targets dropped. */
export const articleExcerpt = (markdown: string): string =>
  markdown
    .replace(/^#{1,6}\s+|^[-*>]\s+|^\d+[.)]\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

/** A post that only carries its X Article reads better without the bare `x.com/i/article/<id>` link. */
const withoutArticleLink = (text: string): string => text.replace(/\s*https?:\/\/(?:x|twitter)\.com\/i\/article\/\d+\s*/g, " ").trim();

export function toXPost(v: unknown): XPost | undefined {
  if (!isObj(v)) return undefined;
  const author = isObj(v.author) ? v.author : {};
  const quote = isObj(v.quote) ? v.quote : null;
  const qa = quote && isObj(quote.author) ? quote.author : {};
  const article = isObj(v.article) ? v.article : null;
  const handle = str(author.handle ?? author.screen_name ?? v.authorHandle, "");
  const name = str(author.name ?? v.authorName, handle);
  const articleTitle = article ? str(article.title, "") : optStr(v.articleTitle);
  const articleMarkdown = article ? optStr(article.markdown) : optStr(v.articleMarkdown);
  const excerpt = article ? str(article.excerpt ?? article.preview_text, "") : articleExcerpt(articleMarkdown ?? "");
  const snapshot = toXSnapshot(v);
  const media = arr(v.media).flatMap(toXMedia);
  const quoteText = quote ? str(quote.text, "") : optStr(v.quoteText);
  return {
    url: str(v.url, ""),
    author: { name, handle, avatarUrl: optStr(author.avatarUrl ?? author.avatar_url) },
    text: articleTitle ? withoutArticleLink(str(v.text, "")) : str(v.text, ""),
    createdAt: optStr(v.createdAt ?? v.created_at),
    quote: quoteText
      ? {
          author: {
            name: str(qa.name, "Quoted post"),
            handle: str(qa.handle ?? qa.screen_name, "x"),
          },
          text: quoteText,
        }
      : undefined,
    article: articleTitle ? { title: articleTitle, excerpt, ...(articleMarkdown ? { markdown: articleMarkdown } : {}) } : undefined,
    mediaUrls: arr(v.mediaUrls).filter(isHttpUrl),
    ...(media.length > 0 ? { media } : {}),
    ...(snapshot ? { snapshot } : {}),
  };
}

/** Image card JSON content: `{ url, alt, naturalWidth, naturalHeight }`. */
export function toImage(v: unknown): ImageContent | undefined {
  if (!isObj(v) || typeof v.url !== "string" || !v.url) return undefined;
  const w = num(v.naturalWidth, 0);
  const h = num(v.naturalHeight, 0);
  return { url: v.url, alt: str(v.alt, ""), ...(w > 0 && h > 0 ? { naturalWidth: w, naturalHeight: h } : {}) };
}

export function toCard(v: unknown, prev?: Card): Card | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  const frameSrc = isObj(v.frame) ? v.frame : v;
  const zIndex = isObj(v.frame) ? v.frame.zIndex : v.zIndex;
  return {
    id: v.id,
    kind: pick(v.kind, CARD_KINDS, prev?.kind ?? "html"),
    title: str(v.title ?? v.name, prev?.title ?? v.id),
    rev: num(v.rev, prev?.rev ?? 1),
    frame: toFrame(frameSrc, prev?.frame),
    order: typeof zIndex === "string" ? zIndex : (prev?.order ?? ""),
    url: optStr(v.url) ?? prev?.url,
    pngUrl: optStr(v.pngUrl) ?? prev?.pngUrl,
    x: toXPost(v.x ?? v.post) ?? prev?.x,
    image: toImage(v.image) ?? prev?.image,
  };
}

/** Server marks carry a world `anchor` + `target` box; local/fallback marks carry `note: { dx, dy }` directly. */
function wireOffset(v: Loose, cardId: string | null): { dx: number; dy: number } {
  const anchor = isObj(v.anchor) ? v.anchor : {};
  const target = isObj(v.target) ? v.target : {};
  const box = { x: num(target.x, 0), y: num(target.y, 0), w: num(target.w, 0), h: num(target.h, 0) };
  return noteOffsetFromWire(cardId, { x: num(anchor.x, 0), y: num(anchor.y, 0) }, box);
}

function toNote(v: Loose, cardId: string | null): MarkNoteData | undefined {
  const note = isObj(v.note) ? v.note : null;
  const text = note ? str(note.text, "") : optStr(v.text);
  if (text === undefined) return undefined;
  const tone = isTone(note?.tone ?? v.tone) ? ((note?.tone ?? v.tone) as MarkNoteData["tone"]) : undefined;
  const offset = note && typeof note.dx === "number" ? { dx: num(note.dx, 32), dy: num(note.dy, 0) } : wireOffset(v, cardId);
  return { text, ...offset, ...(tone ? { tone } : {}) };
}

function toElement(v: unknown): MarkElement | undefined {
  if (!isObj(v) || typeof v.selector !== "string" || !v.selector) return undefined;
  return { selector: v.selector, tag: str(v.tag, ""), textSnippet: str(v.textSnippet, ""), outerHtmlSnippet: str(v.outerHtmlSnippet, "") };
}

/** `cardId: null` (or `""`) is a free-floating sticky note. */
export function toMark(v: unknown): Mark | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  const target = isObj(v.target) ? v.target : {};
  const cardId = str(v.cardId ?? target.cardId, "") || null;
  const element = toElement(target.element ?? v.element);
  return {
    id: v.id,
    label: str(v.label, `#${v.id}`),
    cardId,
    status: pick(v.status, MARK_STATUSES, "open"),
    note: toNote(v, cardId),
    ...(element ? { element } : {}),
  };
}

const PRIMITIVE_KINDS: readonly AgentPrimitiveKind[] = ["frame", "rect", "diamond", "ellipse", "line", "arrow", "text"];
const ROUTINGS: readonly LineRouting[] = ["straight", "curved", "elbow"];
const FILL_STYLES: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
export const AGENT_COBALT = "#2f3cff";

export function toPrimitive(v: unknown): AgentPrimitive | null {
  if (!isObj(v) || typeof v.id !== "string" || !PRIMITIVE_KINDS.includes(v.kind as AgentPrimitiveKind)) return null;
  const color = typeof v.color === "string" && HEX_COLOR.test(v.color) ? v.color : AGENT_COBALT;
  return {
    id: v.id,
    kind: v.kind as AgentPrimitiveKind,
    x: num(v.x, 0),
    y: num(v.y, 0),
    w: num(v.w, 0),
    h: num(v.h, 0),
    color,
    ...(typeof v.text === "string" ? { text: v.text } : {}),
    ...(ROUTINGS.includes(v.routing as LineRouting) ? { routing: v.routing as LineRouting } : {}),
    ...(FILL_STYLES.includes(v.fillStyle as FillStyle) ? { fillStyle: v.fillStyle as FillStyle } : {}),
  };
}

function markShapes(v: unknown): InkShape[] {
  if (!isObj(v) || typeof v.id !== "string") return [];
  const markId = v.id;
  return arr(v.shapes).filter(isInkShape).map((s) => ({ ...s, markId }));
}

function isInkShape(v: unknown): v is InkShape {
  return isObj(v) && typeof v.id === "string" && typeof v.kind === "string";
}

/** Assign fractional-index keys to any card that arrived without one, preserving wire order. */
function ensureOrder(cards: Card[]): Card[] {
  const missing = cards.filter((c) => !c.order).length;
  if (missing === 0) return cards;
  const top = cards.reduce<string | null>((m, c) => (c.order && (m === null || c.order > m) ? c.order : m), null);
  const keys = generateNKeysBetween(top, null, missing);
  let i = 0;
  return cards.map((c) => (c.order ? c : { ...c, order: keys[i++] ?? "" }));
}

/** Stable client id for a server edge, which is identified only by its endpoints. */
export const edgeId = (from: string, to: string): string => `${from}->${to}`;

const ARROW_STYLES: readonly ArrowStyle[] = ["smooth", "sketchy"];
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Optional edge look from the wire (`bend: {dx, dy}` there, a `Point` here); invalid fields are dropped. */
function edgeLook(e: Record<string, unknown>): Pick<Edge, "style" | "routing" | "color" | "bend"> {
  const b = isObj(e.bend) ? e.bend : null;
  return {
    ...(ARROW_STYLES.includes(e.style as ArrowStyle) ? { style: e.style as ArrowStyle } : {}),
    ...(ROUTINGS.includes(e.routing as LineRouting) ? { routing: e.routing as LineRouting } : {}),
    ...(typeof e.color === "string" && HEX_COLOR.test(e.color) ? { color: e.color } : {}),
    ...(b && isFiniteNum(b.dx) && isFiniteNum(b.dy) ? { bend: { x: b.dx, y: b.dy } } : {}),
  };
}

/** Server edge body: endpoints plus whichever look fields are set. */
export function edgeWire(e: Edge): Record<string, unknown> {
  return {
    from: e.from,
    to: e.to,
    ...(e.style ? { style: e.style } : {}),
    ...(e.routing ? { routing: e.routing } : {}),
    ...(e.color ? { color: e.color } : {}),
    ...(e.bend ? { bend: { dx: Math.round(e.bend.x * 100) / 100, dy: Math.round(e.bend.y * 100) / 100 } } : {}),
  };
}

export function normalizeBoard(json: unknown): { board: Board; palette: Palette | null } {
  const o = isObj(json) ? json : {};
  const cards = ensureOrder(arr(o.cards).map((c) => toCard(c)).filter((c): c is Card => c !== null));
  const edges: Edge[] = arr(o.links ?? o.edges)
    .filter(isObj)
    .map((e) => {
      const from = str(e.from ?? e.source, "");
      const to = str(e.to ?? e.target, "");
      return { id: str(e.id, edgeId(from, to)), from, to, ...edgeLook(e) };
    })
    .filter((e) => e.from && e.to);
  const rawMarks = arr(o.marks);
  const marks = rawMarks.map(toMark).filter((m): m is Mark => m !== null);
  const ink = [...arr(o.ink).filter(isInkShape), ...rawMarks.flatMap(markShapes)];
  const primitives = arr(o.primitives).map(toPrimitive).filter((p): p is AgentPrimitive => p !== null);
  return { board: { cards, frames: [], edges, marks, ink, primitives, seq: num(o.seq, 0) }, palette: isPalette(o.palette) ? o.palette : null };
}

// ── SSE live patches ────────────────────────────────────────────────────────

export interface DeskEvent {
  readonly seq: number;
  readonly type: string;
  readonly data: Loose;
}

const CARD_EVENTS = new Set(["card.created", "card.updated", "card.written", "card.reverted"]);
const FRAME_EVENTS = new Set(["card.frame", "card.placed"]);
const MARK_EVENTS = new Set(["mark.created", "mark.updated", "mark.acked", "mark.replied", "mark.resolved"]);
export const STREAM_EVENT_TYPES = [
  ...CARD_EVENTS,
  ...FRAME_EVENTS,
  ...MARK_EVENTS,
  "card.deleted",
  "board.palette",
  "palette.changed",
  "canvas.updated",
  "viewport.focus",
];

export interface FocusTarget {
  readonly cardId: string | null;
  readonly bounds: Bounds | null;
}

const toBounds = (v: unknown): Bounds | null =>
  isObj(v) && num(v.w, 0) > 0 && num(v.h, 0) > 0 ? { x: num(v.x, 0), y: num(v.y, 0), w: num(v.w, 0), h: num(v.h, 0) } : null;

/** `viewport.focus` payload, or null when the event names neither a card nor a region. */
export function focusTargetOf(ev: DeskEvent): FocusTarget | null {
  if (ev.type !== "viewport.focus") return null;
  const focus = isObj(ev.data.focus) ? ev.data.focus : ev.data;
  const cardId = str(focus.cardId, "") || null;
  const bounds = toBounds(focus.bounds);
  return cardId || bounds ? { cardId, bounds } : null;
}

/** Keep the local x/y of a card the human is dragging right now; everything else follows the server. */
function guardDrag(next: Card, prev: Card | undefined, dragging: ReadonlySet<string>): Card {
  if (!prev || !dragging.has(next.id)) return next;
  return { ...next, frame: { ...next.frame, x: prev.frame.x, y: prev.frame.y } };
}

function upsertCard(board: Board, raw: unknown, dragging: ReadonlySet<string>): Board | null {
  const id = isObj(raw) ? raw.id : undefined;
  const prev = board.cards.find((c) => c.id === id);
  const parsed = toCard(raw, prev);
  if (!parsed) return null;
  const card = guardDrag(parsed, prev, dragging);
  if (prev) return { ...board, cards: board.cards.map((c) => (c.id === card.id ? card : c)) };
  return { ...board, cards: ensureOrder([...board.cards, card]) };
}

function patchFrame(board: Board, data: Loose, dragging: ReadonlySet<string>): Board | null {
  const id = str(data.cardId ?? data.id, "");
  const prev = board.cards.find((c) => c.id === id);
  const src = isObj(data.frame) ? data.frame : data;
  const hasGeom = typeof src.x === "number" || typeof src.y === "number" || typeof src.w === "number" || typeof src.h === "number";
  if (!prev || !hasGeom) return null;
  return upsertCard(board, { id, frame: { ...prev.frame, zIndex: prev.order, ...src } }, dragging);
}

function upsertMark(board: Board, raw: unknown): Board | null {
  const mark = toMark(raw);
  if (!mark) return null;
  const exists = board.marks.some((m) => m.id === mark.id);
  const marks = exists ? board.marks.map((m) => (m.id === mark.id ? { ...m, ...mark, note: mark.note ?? m.note } : m)) : [...board.marks, mark];
  const shapes = markShapes(raw);
  const ink = shapes.length ? [...board.ink.filter((s) => s.markId !== mark.id), ...shapes] : board.ink;
  return { ...board, marks, ink };
}

/** Server marks win, but keep each note's stable React key and any not-yet-posted local sticky notes. */
function mergeMarks(local: readonly Mark[], server: readonly Mark[]): Mark[] {
  const keys = new Map(local.flatMap((m) => (m.clientKey ? [[m.id, m.clientKey] as const] : [])));
  const merged = server.map((m) => {
    const clientKey = keys.get(m.id);
    return clientKey ? { ...m, clientKey } : m;
  });
  return [...merged, ...local.filter((m) => m.id.startsWith("local-"))];
}

/** Merge a freshly fetched server snapshot into local board state, preserving local ink and active drags. */
export function mergeServerBoard(local: Board, server: Board, dragging: ReadonlySet<string>): Board {
  const prevById = new Map(local.cards.map((c) => [c.id, c]));
  const cards = ensureOrder(
    server.cards.map((c) => {
      const prev = prevById.get(c.id);
      return guardDrag(c.image || !prev?.image ? c : { ...c, image: prev.image }, prev, dragging);
    }),
  );
  const serverInkIds = new Set(server.ink.map((s) => s.id));
  const ink = [...local.ink.filter((s) => !serverInkIds.has(s.id)), ...server.ink];
  return {
    cards,
    frames: local.frames,
    edges: server.edges,
    marks: mergeMarks(local.marks, server.marks),
    ink,
    primitives: server.primitives ?? [],
    seq: Math.max(local.seq, server.seq),
  };
}

/** Drops cards and every lineage edge touching them. */
export function removeCards(board: Board, ids: ReadonlySet<string>): Board {
  if (!board.cards.some((c) => ids.has(c.id))) return board;
  return { ...board, cards: board.cards.filter((c) => !ids.has(c.id)), edges: board.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)) };
}

function applyKnown(board: Board, ev: DeskEvent, dragging: ReadonlySet<string>): Board | null {
  const payload = ev.data.card ?? ev.data.mark ?? ev.data;
  if (CARD_EVENTS.has(ev.type)) return upsertCard(board, payload, dragging);
  if (FRAME_EVENTS.has(ev.type)) return patchFrame(board, ev.data, dragging);
  if (MARK_EVENTS.has(ev.type)) return upsertMark(board, payload);
  if (ev.type === "card.deleted") return removeCards(board, new Set([str(ev.data.cardId ?? ev.data.id, "")]));
  return null;
}

/** Apply one SSE event. Returns null when the event is unknown and the caller should refetch the board. */
export function applyEvent(board: Board, ev: DeskEvent, dragging: ReadonlySet<string>): Board | null {
  if (ev.seq > 0 && ev.seq <= board.seq) return board;
  const next = applyKnown(board, ev, dragging);
  return next === null ? null : { ...next, seq: Math.max(board.seq, ev.seq) };
}

export function parseStreamMessage(type: string, data: string, lastEventId: string): DeskEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (!isObj(parsed)) return null;
    const seq = num(parsed.seq, Number(lastEventId) || 0);
    return { seq, type: str(parsed.type, type), data: isObj(parsed.data) ? parsed.data : parsed };
  } catch {
    return null;
  }
}

// ── HTTP client ─────────────────────────────────────────────────────────────

export interface Revision {
  readonly label: string;
  readonly sha: string;
  readonly at?: string;
}

const revNumber = (r: Revision): number => Number(/\d+/.exec(r.label)?.[0] ?? Number.NaN);

/** History arrives newest-first; the Deep Dive lists `v1 … vN` so the last pill is the latest revision. */
export function oldestFirst(revs: readonly Revision[]): Revision[] {
  const reversed = revs.toReversed();
  return reversed.every((r) => Number.isFinite(revNumber(r))) ? reversed.toSorted((a, b) => revNumber(a) - revNumber(b)) : reversed;
}

export interface MarkDraft {
  readonly cardId: string;
  readonly shapes: readonly InkShape[];
  readonly note?: MarkNoteData;
  readonly surface?: "board" | "deep-dive";
  readonly viewport?: "desktop" | "mobile";
}

const JSON_HEADERS = { "content-type": "application/json" };
const newKey = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`);

export class DeskClient {
  online = false;

  constructor(private readonly base = API_BASE) {}

  private async json(path: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(`${this.base}${path}`, { ...init, headers: { ...JSON_HEADERS, ...init?.headers } });
    if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${path} → ${res.status}`);
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  }

  private async send(path: string, method: string, body?: unknown, headers?: Record<string, string>): Promise<unknown> {
    if (!this.online) return null;
    try {
      return await this.json(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers });
    } catch {
      return null;
    }
  }

  /** Live board, or the realistic fallback when the Desk daemon is unreachable (standalone dev). */
  async loadBoard(): Promise<{ board: Board; palette: Palette | null; live: boolean }> {
    try {
      const { board, palette } = normalizeBoard(await this.json("/v1/board"));
      this.online = true;
      return { board, palette, live: true };
    } catch {
      this.online = false;
      return { board: FALLBACK_BOARD, palette: null, live: false };
    }
  }

  patchFrame(card: Card): Promise<unknown> {
    const { x, y, w, h } = card.frame;
    return this.send(`/v1/cards/${encodeURIComponent(card.id)}/frame`, "PATCH", { x, y, w, h, zIndex: card.order });
  }

  /**
   * Replaces every edge pointing at `toCardId` (the server keys edges by their target card) via
   * `PATCH /v1/cards/:id/frame`.
   */
  async patchIncomingEdges(toCardId: string, edges: readonly Edge[]): Promise<boolean> {
    const wire = edges.filter((e) => e.to === toCardId).map(edgeWire);
    return (await this.send(`/v1/cards/${encodeURIComponent(toCardId)}/frame`, "PATCH", { edges: wire })) !== null;
  }

  async postMark(draft: MarkDraft): Promise<Mark | null> {
    return toMark(await this.send("/v1/marks", "POST", { ...draft, shapes: toWireShapes(draft.shapes) }, { "Idempotency-Key": newKey() }));
  }

  /** Region mark (no card required); resolves to the server mark id (`m7`) or null when offline/rejected. */
  async postRegionMark(mark: RegionMark): Promise<string | null> {
    const saved = await this.send("/v1/marks", "POST", mark, { "Idempotency-Key": newKey() });
    return isObj(saved) && typeof saved.id === "string" ? saved.id : null;
  }

  /** Create-only card write (`If-None-Match: *`). */
  async createCard(id: string, body: { kind: CardKind; title: string; content: string; frame: Frame }): Promise<boolean> {
    const idempotencyKey = newKey();
    const payload = { ...body, frame: { ...body.frame, zIndex: 0 }, idempotencyKey };
    return (await this.send(`/v1/cards/${encodeURIComponent(id)}`, "PUT", payload, { "If-None-Match": "*", "Idempotency-Key": idempotencyKey })) !== null;
  }

  /** `POST /v1/cards/:id/fork`: a sibling variant to the right with a lineage edge; resolves to its id. */
  async forkCard(id: string): Promise<string | null> {
    const out = await this.send(`/v1/cards/${encodeURIComponent(id)}/fork`, "POST", { idempotencyKey: newKey() });
    return isObj(out) && typeof out.id === "string" ? out.id : null;
  }

  /** Raw raster upload → `/a/<id>.<ext>`, or null when offline or rejected. */
  async uploadAsset(file: Blob): Promise<string | null> {
    if (!this.online) return null;
    try {
      const res = await fetch(`${this.base}/v1/assets`, { method: "POST", body: file, headers: { "content-type": file.type } });
      const out: unknown = res.ok ? await res.json() : null;
      return isObj(out) && typeof out.url === "string" ? `${this.base}${out.url}` : null;
    } catch {
      return null;
    }
  }

  /** Sticky note → canonical `CreateMarkRequest` (works with or without a card). */
  async postNote(mark: Mark, frame: Frame | null): Promise<Mark | null> {
    const note = mark.note;
    if (!note) return null;
    const body = { text: note.text, ...(note.tone ? { tone: note.tone } : {}), ...noteWire(mark, frame), strokes: [], shapes: [] };
    return toMark(await this.send("/v1/marks", "POST", body, { "Idempotency-Key": newKey() }));
  }

  /** `PATCH /v1/marks/:id` (human-only) with the note's full text, tone, and position; true on 200. */
  async updateNote(mark: Mark, frame: Frame | null): Promise<boolean> {
    const note = mark.note;
    if (!note) return false;
    const body = { text: note.text, tone: note.tone ?? "default", ...noteWire(mark, frame) };
    return (await this.send(`/v1/marks/${encodeURIComponent(mark.id)}`, "PATCH", body)) !== null;
  }

  async resolveMark(id: string): Promise<boolean> {
    return (await this.send(`/v1/marks/${encodeURIComponent(id)}/resolve`, "POST")) !== null;
  }

  /** Resolves to the ingested card ids (`x-<tweetId>`), or null when offline or rejected. */
  async ingestX(url: string): Promise<string[] | null> {
    const out = await this.send("/v1/ingest/x", "POST", { refs: [url], idempotencyKey: newKey() });
    return isObj(out) ? arr(out.cards).flatMap((c) => (isObj(c) && typeof c.id === "string" ? [c.id] : [])) : null;
  }

  /** `DELETE /v1/cards/:id` (human-only); true on 200. */
  async deleteCard(id: string): Promise<boolean> {
    return (await this.send(`/v1/cards/${encodeURIComponent(id)}`, "DELETE")) !== null;
  }

  setPalette(palette: Palette): Promise<unknown> {
    return this.send("/v1/board/palette", "PUT", { palette });
  }

  async cardHistory(card: Card): Promise<Revision[]> {
    const raw = this.online ? await this.send(`/v1/cards/${encodeURIComponent(card.id)}/history`, "GET") : null;
    const list = isObj(raw) ? arr(raw.revisions ?? raw.history) : arr(raw);
    const revs = list.filter(isObj).map((r, i) => ({ label: str(r.label, `v${list.length - i}`), sha: str(r.sha ?? r.commit, String(i + 1)), at: optStr(r.at ?? r.timestamp) }));
    if (revs.length) return oldestFirst(revs);
    return Array.from({ length: Math.max(1, card.rev) }, (_, i) => ({ label: `v${i + 1}`, sha: String(i + 1) }));
  }

  /** SSE live updates with Last-Event-ID resume (EventSource reconnects on its own). */
  subscribe(since: number, onEvent: (ev: DeskEvent) => void, onStatus: (s: ConnectionStatus) => void): () => void {
    if (!this.online || typeof EventSource === "undefined") {
      onStatus(this.online ? "live" : "offline");
      return () => undefined;
    }
    const es = new EventSource(`${this.base}/v1/stream?since=${since}`);
    const handle = (e: MessageEvent<string>): void => {
      const ev = parseStreamMessage(e.type, e.data, e.lastEventId);
      if (ev) onEvent(ev);
    };
    onStatus("connecting");
    es.onopen = () => onStatus("live");
    es.onerror = () => onStatus(es.readyState === EventSource.CLOSED ? "offline" : "connecting");
    es.onmessage = handle;
    for (const t of STREAM_EVENT_TYPES) es.addEventListener(t, handle);
    return () => es.close();
  }
}

/** Groups freshly drawn ink per target card and posts one mark after the pen rests. */
export function createInkQueue(flush: (cardId: string, shapes: InkShape[]) => void, delayMs = 1200) {
  const pending = new Map<string, InkShape[]>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flushNow = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const [cardId, shapes] of pending) flush(cardId, shapes);
    pending.clear();
  };
  return {
    push(cardId: string, shape: InkShape): void {
      pending.set(cardId, [...(pending.get(cardId) ?? []), shape]);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flushNow, delayMs);
    },
    flushNow,
  };
}
