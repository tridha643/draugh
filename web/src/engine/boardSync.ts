import { generateNKeysBetween } from "fractional-indexing";
import { apiBase, websocketUrl, type LiveTransport } from "../host";
import { cappedStyles, toRect } from "./bridge";
import type {
  LineRange,
  AgentPrimitive,
  AgentPrimitiveKind,
  ArrowBinding,
  ArrowStyle,
  Board,
  Bounds,
  CanvasFrame,
  Card,
  CardKind,
  ConnectionStatus,
  Edge,
  FillStyle,
  Frame,
  HeightMode,
  ImageContent,
  InkPoint,
  InkShape,
  LineRouting,
  Mark,
  MarkReply,
  MarkElement,
  MarkNoteData,
  MarkStatus,
  MarkTargetKind,
  MarkTargetRef,
  Palette,
  Point,
  RoughKind,
  SectionAnchor,
  SnapAnchor,
  XMedia,
  XPost,
  XSnapshot,
} from "../types";
import { BIND_TARGET_KINDS, PALETTES, SNAP_ANCHORS, TEXT_FONT_FAMILIES } from "../types";
import { toSnapshots, type BoardSnapshot } from "./activity";
import { toTraceSteps, type TraceStep } from "./trace";
import { FALLBACK_BOARD } from "./fallbackBoard";
import { toWireShapes, type RegionMark } from "./generate";
import { clampNoteSize, isTone, noteOffsetFromWire, noteSizeField, noteSizeWire, noteWire, type NoteSize } from "./notes";

export { FALLBACK_BOARD };

const env = import.meta.env as Record<string, string | undefined>;

/** Sandboxed artifact origin (`:4243`). Overridable with VITE_DESK_SANDBOX for tailscale-serve setups. */
export function sandboxOrigin(): string {
  if (env.VITE_DESK_SANDBOX) return env.VITE_DESK_SANDBOX;
  if (typeof location === "undefined") return "";
  return `${location.protocol}//${location.hostname}:4243`;
}

export const DEFAULT_BOARD_ID = "main";

/** `path` scoped to `board` with `?board=` (or `&board=`); board `main` keeps the bare path. */
export function boardPath(path: string, board: string): string {
  if (board === DEFAULT_BOARD_ID) return path;
  return `${path}${path.includes("?") ? "&" : "?"}board=${encodeURIComponent(board)}`;
}

/** The board a card belongs to, read off the `?board=` the server puts on non-main card render URLs. */
export const cardBoard = (card: Pick<Card, "url">): string =>
  (card.url ? URL.parse(card.url, "http://desk.invalid")?.searchParams.get("board") : null) || DEFAULT_BOARD_ID;

/** `GET /v1/cards/:id?raw=1` on the card's own board. */
export const cardRawUrl = (card: Pick<Card, "id" | "url">): string =>
  `${apiBase()}${boardPath(`/v1/cards/${encodeURIComponent(card.id)}?raw=1`, cardBoard(card))}`;

export function sandboxUrl(card: Pick<Card, "id" | "rev" | "url">, palette: Palette, revSha?: string): string {
  const isRemoteBrowser = typeof location !== "undefined" && location.hostname !== "127.0.0.1" && location.hostname !== "localhost";
  const useBrowserOrigin = isRemoteBrowser && (!card.url || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(card.url));
  const base = !useBrowserOrigin && card.url ? card.url : boardPath(`${sandboxOrigin()}/s/${encodeURIComponent(card.id)}`, cardBoard(card));
  const params = new URLSearchParams({ palette, rev: revSha ?? String(card.rev) });
  return `${base}${base.includes("?") ? "&" : "?"}${params.toString()}`;
}

/** `GET /v1/cards/:id/markdown` on the card's own board. */
export const cardMarkdownUrl = (card: Pick<Card, "id" | "url">): string =>
  `${apiBase()}${boardPath(`/v1/cards/${encodeURIComponent(card.id)}/markdown`, cardBoard(card))}`;

export const cardPngUrl = (card: Pick<Card, "id" | "rev" | "pngUrl" | "url">): string =>
  card.pngUrl ?? `${apiBase()}${boardPath(`/v1/cards/${encodeURIComponent(card.id)}?png=1&rev=${card.rev}`, cardBoard(card))}`;

// ── wire normalization (boardListView → local Board) ────────────────────────

type Loose = Record<string, unknown>;
const ARROW_STYLES: readonly ArrowStyle[] = ["smooth", "sketchy"];
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const CARD_KINDS: readonly CardKind[] = ["html", "md", "diff", "shader", "x-post", "image", "code", "terminal", "json", "trace"];
const MARK_STATUSES: readonly MarkStatus[] = ["open", "seen", "working", "addressed", "resolved"];

const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);

export const isPalette = (v: unknown): v is Palette => PALETTES.includes(v as Palette);

const HEIGHT_MODES: readonly HeightMode[] = ["auto", "fixed"];

function toFrame(v: unknown, fallback?: Frame): Frame {
  const f = isObj(v) ? v : {};
  const frame = { x: num(f.x, fallback?.x ?? 0), y: num(f.y, fallback?.y ?? 0), w: num(f.w, fallback?.w ?? 480), h: num(f.h, fallback?.h ?? 320) };
  const heightMode = HEIGHT_MODES.find((m) => m === f.heightMode) ?? fallback?.heightMode;
  return heightMode ? { ...frame, heightMode } : frame;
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

/** Image card JSON content: `{ url, alt, naturalWidth, naturalHeight, caption? }`. */
export function toImage(v: unknown): ImageContent | undefined {
  if (!isObj(v) || typeof v.url !== "string" || !v.url) return undefined;
  const w = num(v.naturalWidth, 0);
  const h = num(v.naturalHeight, 0);
  const caption = str(v.caption, "").trim();
  return {
    url: v.url,
    alt: str(v.alt, ""),
    ...(w > 0 && h > 0 ? { naturalWidth: w, naturalHeight: h } : {}),
    ...(caption ? { caption } : {}),
  };
}

/** Stack order comes from the wire's integer `zIndex` (see `rankByZIndex`); a known card keeps its local key. */
export function toCard(v: unknown, prev?: Card): Card | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  const frameSrc = isObj(v.frame) ? v.frame : v;
  return {
    id: v.id,
    kind: pick(v.kind, CARD_KINDS, prev?.kind ?? "html"),
    title: str(v.title ?? v.name, prev?.title ?? v.id),
    rev: num(v.rev, prev?.rev ?? 1),
    frame: toFrame(frameSrc, prev?.frame),
    order: prev?.order ?? "",
    url: optStr(v.url) ?? prev?.url,
    pngUrl: optStr(v.pngUrl) ?? prev?.pngUrl,
    x: toXPost(v.x ?? v.post) ?? prev?.x,
    image: toImage(v.image) ?? prev?.image,
  };
}

/** Server marks carry a world `anchor` + `target` box; local/fallback marks carry `note: { dx, dy }` directly. */
function wireOffset(v: Loose, ref: MarkTargetRef | null): { dx: number; dy: number } {
  const anchor = isObj(v.anchor) ? v.anchor : {};
  const target = isObj(v.target) ? v.target : {};
  const box = { x: num(target.x, 0), y: num(target.y, 0), w: num(target.w, 0), h: num(target.h, 0) };
  return noteOffsetFromWire(ref, { x: num(anchor.x, 0), y: num(anchor.y, 0) }, box);
}

/** Manual note size: server marks carry `noteSize: { w, h }`, local / fallback notes carry `note.w` / `note.h`. */
function toNoteSize(v: Loose, note: Loose | null): NoteSize | null {
  const size = isObj(v.noteSize) ? v.noteSize : note;
  return size && typeof size.w === "number" && typeof size.h === "number" ? clampNoteSize({ w: size.w, h: size.h }) : null;
}

function toNote(v: Loose, ref: MarkTargetRef | null): MarkNoteData | undefined {
  const note = isObj(v.note) ? v.note : null;
  const text = note ? str(note.text, "") : optStr(v.text);
  if (text === undefined) return undefined;
  const tone = isTone(note?.tone ?? v.tone) ? ((note?.tone ?? v.tone) as MarkNoteData["tone"]) : undefined;
  const offset = note && typeof note.dx === "number" ? { dx: num(note.dx, 32), dy: num(note.dy, 0) } : wireOffset(v, ref);
  return { text, ...offset, ...(tone ? { tone } : {}), ...noteSizeField(toNoteSize(v, note)) };
}

/** A wire `lineRange` with positive integer bounds in order, else undefined. */
export function toLineRange(v: unknown): LineRange | undefined {
  if (!isObj(v)) return undefined;
  const { start, end } = v;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end)) return undefined;
  return start >= 1 && end >= start ? { start, end } : undefined;
}

function toElement(v: unknown): MarkElement | undefined {
  if (!isObj(v) || typeof v.selector !== "string" || !v.selector) return undefined;
  const styles = cappedStyles(v.styles);
  return {
    selector: v.selector,
    tag: str(v.tag, ""),
    textSnippet: str(v.textSnippet, ""),
    outerHtmlSnippet: str(v.outerHtmlSnippet, ""),
    ...(styles ? { styles } : {}),
    ...(isObj(v.rect) ? { rect: toRect(v.rect) } : {}),
  };
}

const ACK_PRECEDENCE: readonly MarkStatus[] = ["seen", "working", "addressed"];

/** An open mark shows its furthest agent ack (`seenBy`): addressed > working > seen > open. */
function displayedStatus(v: Loose): MarkStatus {
  const status = pick(v.status, MARK_STATUSES, "open");
  if (status !== "open" || !isObj(v.seenBy)) return status;
  const acks = Object.values(v.seenBy);
  return ACK_PRECEDENCE.findLast((s) => acks.includes(s)) ?? "open";
}

const TARGET_KINDS: readonly MarkTargetKind[] = ["card", "shape", "frame", "edge", "primitive"];

/** Wire `target.ref`, else the card ref of a card note, else `null` for a free-floating note. */
function toTargetRef(raw: unknown, cardId: string | null): MarkTargetRef | null {
  if (isObj(raw) && TARGET_KINDS.includes(raw.kind as MarkTargetKind) && typeof raw.id === "string" && raw.id) {
    return { kind: raw.kind as MarkTargetKind, id: raw.id };
  }
  return cardId === null ? null : { kind: "card", id: cardId };
}

function toReply(v: unknown): MarkReply | undefined {
  if (!isObj(v) || typeof v.instance !== "string" || typeof v.body !== "string") return undefined;
  const body = v.body.trim();
  if (!v.instance || !body) return undefined;
  return { instance: v.instance, body, ...(typeof v.status === "string" ? { status: v.status } : {}), ...(typeof v.at === "string" ? { at: v.at } : {}) };
}

/** The wire `replies[]` thread; a server that predates it still sends `latestReply`. */
function toReplies(v: Loose): MarkReply[] {
  const thread = Array.isArray(v.replies) ? v.replies : [v.latestReply];
  return thread.flatMap((r) => toReply(r) ?? []);
}

/** Agent sticky notes carry `authorKind: "agent"` and their author instance; human marks carry neither. */
function agentAuthor(v: Loose): Pick<Mark, "authorKind" | "author"> {
  if (v.authorKind !== "agent") return {};
  return { authorKind: "agent", ...(typeof v.author === "string" && v.author ? { author: v.author } : {}) };
}

/** `cardId: null` (or `""`) with no `target.ref` is a free-floating sticky note. */
export function toMark(v: unknown): Mark | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  const target = isObj(v.target) ? v.target : {};
  const cardId = str(v.cardId ?? target.cardId, "") || null;
  const ref = toTargetRef(target.ref ?? v.targetRef, cardId);
  const element = toElement(target.element ?? v.element);
  const replies = toReplies(v);
  const lineRange = toLineRange(v.lineRange);
  return {
    id: v.id,
    label: str(v.label, `#${v.id}`),
    cardId,
    status: displayedStatus(v),
    note: toNote(v, ref),
    // Always present, so merging a detached server mark over a pinned local one clears the stale ref.
    targetRef: ref ?? undefined,
    ...(replies.length > 0 ? { replies } : {}),
    ...(element ? { element } : {}),
    ...(lineRange ? { lineRange } : {}),
    ...(typeof v.submittedAt === "string" || v.submittedAt === null ? { submittedAt: v.submittedAt } : {}),
    ...agentAuthor(v),
  };
}

const PRIMITIVE_KINDS: readonly AgentPrimitiveKind[] = ["frame", "rect", "diamond", "ellipse", "line", "arrow", "text"];
const ROUTINGS: readonly LineRouting[] = ["straight", "curved", "elbow"];
const FILL_STYLES: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const ifFontFamily = (v: unknown) => {
  const fontFamily = TEXT_FONT_FAMILIES.find((f) => f === v);
  return fontFamily ? { fontFamily } : {};
};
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
    ...ifFontFamily(v.fontFamily),
  };
}

function markShapes(v: unknown): InkShape[] {
  if (!isObj(v) || typeof v.id !== "string") return [];
  const markId = v.id;
  return arr(v.shapes).flatMap((s) => {
    const shape = toInkShape(s);
    return shape ? [{ ...shape, markId }] : [];
  });
}

const ROUGH_KINDS: readonly RoughKind[] = ["rect", "diamond", "ellipse", "line", "arrow"];
const isInkPoint = (p: unknown): p is InkPoint => Array.isArray(p) && p.length === 3 && p.every(isFiniteNum);
const isPoint = (v: unknown): v is Point => isObj(v) && isFiniteNum(v.x) && isFiniteNum(v.y);
const ifStr = <K extends string>(k: K, v: unknown) => (typeof v === "string" ? ({ [k]: v } as Record<K, string>) : {});
const ifNum = <K extends string>(k: K, v: unknown) => (isFiniteNum(v) ? ({ [k]: v } as Record<K, number>) : {});

/** A well-formed DOM section anchor, or null when malformed. */
function toSectionAnchor(v: unknown): SectionAnchor | null {
  if (!isObj(v) || typeof v.selector !== "string" || !v.selector) return null;
  if (![v.offsetX, v.offsetY, v.fallbackDocX, v.fallbackDocY].every(isFiniteNum)) return null;
  const snippet = typeof v.textSnippet === "string" && v.textSnippet ? { textSnippet: v.textSnippet } : {};
  return {
    selector: v.selector,
    ...snippet,
    offsetX: v.offsetX as number,
    offsetY: v.offsetY as number,
    fallbackDocX: v.fallbackDocX as number,
    fallbackDocY: v.fallbackDocY as number,
    ...ifNum("fitPadding", v.fitPadding),
  };
}

/** Optional fields every ink shape shares; invalid values are dropped. */
const inkExtras = (v: Loose) => {
  const anchor = toSectionAnchor(v.sectionAnchor);
  return {
    ...ifStr("markId", v.markId),
    ...ifStr("cardId", v.cardId),
    ...(anchor ? { sectionAnchor: anchor } : {}),
    ...ifNum("rotation", v.rotation),
    ...ifStr("color", v.color),
    ...ifNum("strokeWidth", v.strokeWidth),
    ...ifNum("opacity", v.opacity),
  };
};

/** A well-formed endpoint binding, or null; unknown target kinds or anchors are dropped. */
function toBinding(v: unknown): ArrowBinding | null {
  if (!isObj(v) || typeof v.targetId !== "string" || !v.targetId) return null;
  const kind = BIND_TARGET_KINDS.find((k) => k === v.targetKind);
  const anchor = SNAP_ANCHORS.find((a): a is SnapAnchor => a === v.anchor);
  return kind && anchor ? { targetKind: kind, targetId: v.targetId, anchor } : null;
}

const ifBinding = <K extends string>(k: K, v: unknown) => {
  const b = toBinding(v);
  return b ? ({ [k]: b } as Record<K, ArrowBinding>) : {};
};

const roughExtras = (v: Loose) => ({
  ...(typeof v.fill === "boolean" ? { fill: v.fill } : {}),
  ...(FILL_STYLES.includes(v.fillStyle as FillStyle) ? { fillStyle: v.fillStyle as FillStyle } : {}),
  ...(isPoint(v.curve) ? { curve: { x: v.curve.x, y: v.curve.y } } : {}),
  ...(ROUTINGS.includes(v.routing as LineRouting) ? { routing: v.routing as LineRouting } : {}),
  ...(ARROW_STYLES.includes(v.strokeStyle as ArrowStyle) ? { strokeStyle: v.strokeStyle as ArrowStyle } : {}),
  ...ifBinding("startBinding", v.startBinding),
  ...ifBinding("endBinding", v.endBinding),
});

/** One validated ink shape from the wire (`board.ink` or a mark's shapes), or null when malformed. */
export function toInkShape(v: unknown): InkShape | null {
  if (!isObj(v) || typeof v.id !== "string" || !v.id || !isFiniteNum(v.seed)) return null;
  const base = { id: v.id, seed: v.seed, ...inkExtras(v) };
  if (v.kind === "stroke" && Array.isArray(v.points) && v.points.every(isInkPoint) && isFiniteNum(v.size)) {
    return { ...base, kind: "stroke", points: v.points.map(([x, y, p]) => [x, y, p] as const), size: v.size };
  }
  if (v.kind === "text" && isFiniteNum(v.x) && isFiniteNum(v.y) && typeof v.text === "string" && isFiniteNum(v.size)) {
    return { ...base, kind: "text", x: v.x, y: v.y, text: v.text, size: v.size, ...ifFontFamily(v.fontFamily) };
  }
  const { x1, y1, x2, y2 } = v;
  if (!ROUGH_KINDS.includes(v.kind as RoughKind) || ![x1, y1, x2, y2].every(isFiniteNum)) return null;
  return { ...base, kind: v.kind as RoughKind, x1: x1 as number, y1: y1 as number, x2: x2 as number, y2: y2 as number, ...roughExtras(v) };
}

export function toCanvasFrame(v: unknown): CanvasFrame | null {
  if (!isObj(v) || typeof v.id !== "string" || typeof v.name !== "string") return null;
  const { x, y, w, h } = v;
  if (![x, y, w, h].every(isFiniteNum)) return null;
  return { id: v.id, name: v.name, x: x as number, y: y as number, w: w as number, h: h as number };
}

/** First shape per id wins, so a legacy mark-shape echo of a persisted ink shape never duplicates it. */
function uniqueById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((s) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });
}

/** Sorts cards by the wire's integer `zIndex` (stable for ties) and assigns fractional keys in that order. */
function rankByZIndex(raw: readonly unknown[]): Card[] {
  const parsed = raw.flatMap((v) => {
    const card = toCard(v);
    if (!card || !isObj(v)) return [];
    const frame = isObj(v.frame) ? v.frame : v;
    return [{ card, z: num(frame.zIndex, 0) }];
  });
  const sorted = parsed.toSorted((a, b) => a.z - b.z);
  const keys = generateNKeysBetween(null, null, sorted.length);
  return sorted.map(({ card }, i) => ({ ...card, order: keys[i] ?? "" }));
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
  const cards = rankByZIndex(arr(o.cards));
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
  const ink = uniqueById([...arr(o.ink).flatMap((s) => toInkShape(s) ?? []), ...rawMarks.flatMap(markShapes)]);
  const frames = uniqueById(arr(o.frames).flatMap((f) => toCanvasFrame(f) ?? []));
  const primitives = arr(o.primitives).map(toPrimitive).filter((p): p is AgentPrimitive => p !== null);
  return { board: { cards, frames, edges, marks, ink, primitives, seq: num(o.seq, 0) }, palette: isPalette(o.palette) ? o.palette : null };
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
  "board.restored",
  "viewport.focus",
  "workspace.updated",
  "trace.updated",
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
  return upsertCard(board, { id, frame: { ...prev.frame, ...src } }, dragging);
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

/** True when an SSE event came from an agent (or a legacy non-loopback stream without `authorKind`). */
export function isAgentEvent(ev: DeskEvent): boolean {
  if (ev.data.authorKind === "agent") return true;
  if (ev.data.authorKind === "human") return false;
  return typeof ev.data.instance === "string" ? ev.data.instance !== "local@loopback" : true;
}

/** Server marks win, keeping each note's stable React key, unposted local notes, and active local drafts. */
function mergeMarks(local: readonly Mark[], server: readonly Mark[], pendingNoteIds?: ReadonlySet<string>): Mark[] {
  const byId = new Map(local.map((m) => [m.id, m]));
  const merged = server.map((m) => {
    const prev = byId.get(m.id);
    if (!prev) return m;
    const base = prev.clientKey ? { ...m, clientKey: prev.clientKey } : m;
    if (pendingNoteIds?.has(m.id) && prev.note) {
      return { ...base, note: prev.note, targetRef: prev.targetRef, cardId: prev.cardId };
    }
    return base;
  });
  return [...merged, ...local.filter((m) => m.id.startsWith("local-"))];
}

/** Server cards in local array order (so live iframes never remount), then cards new to this browser. */
function serverCardsInLocalOrder(local: readonly Card[], server: readonly Card[]): Card[] {
  const rank = new Map(local.map((c, i) => [c.id, i]));
  return server.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}

/**
 * Merge a freshly fetched server snapshot into local board state. Card stack order follows the server's integer
 * `zIndex`, active drags keep their local x/y, and `canvas: "local"` keeps this browser's ink and frames (an
 * unsaved or in-flight `PUT /v1/board/canvas`, or the echo of our own save) instead of the server's copy.
 */
export function mergeServerBoard(
  local: Board,
  server: Board,
  dragging: ReadonlySet<string>,
  canvas: "local" | "server" = "local",
  pendingNoteIds?: ReadonlySet<string>,
): Board {
  const prevById = new Map(local.cards.map((c) => [c.id, c]));
  const cards = serverCardsInLocalOrder(local.cards, server.cards).map((c) => {
    const prev = prevById.get(c.id);
    return guardDrag(c.image || !prev?.image ? c : { ...c, image: prev.image }, prev, dragging);
  });
  const canvasSource = canvas === "server" ? server : local;
  return {
    cards,
    frames: canvasSource.frames,
    edges: server.edges,
    marks: mergeMarks(local.marks, server.marks, pendingNoteIds),
    ink: canvasSource.ink,
    primitives: server.primitives ?? [],
    seq: Math.max(local.seq, server.seq),
  };
}

/** Stable fingerprint of human ink and frames, comparable between a local board and a fetched server board. */
export const canvasKey = (b: Pick<Board, "ink" | "frames">): string =>
  JSON.stringify([b.ink.map(toInkShape), b.frames.map(toCanvasFrame)]);

const inboundWire = (edges: readonly Edge[], to: string): string => JSON.stringify(edges.filter((e) => e.to === to).map(edgeWire));

/** Cards (still on the board) whose inbound edges differ between two snapshots; the server keys edges by target card. */
export function changedEdgeTargets(prev: Board, next: Board): string[] {
  if (prev.edges === next.edges) return [];
  const live = new Set(next.cards.map((c) => c.id));
  const targets = new Set([...prev.edges, ...next.edges].map((e) => e.to));
  return [...targets].filter((to) => live.has(to) && inboundWire(prev.edges, to) !== inboundWire(next.edges, to));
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

/** Only a real commit SHA can be reverted to; the offline fallback numbers its revisions `1 … N`. */
export const isCommitSha = (sha: string): boolean => /^[0-9a-f]{7,64}$/.test(sha);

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
  /** Set by `GET /v1/board` (`readonly: true`) or the host; every write becomes a no-op returning null. */
  readonly = false;

  /** Every board route goes to `board`; assets stay shared across boards. */
  constructor(
    private readonly base = apiBase(),
    readonly board = DEFAULT_BOARD_ID,
  ) {}

  private async json(path: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(`${this.base}${boardPath(path, this.board)}`, { ...init, headers: { ...JSON_HEADERS, ...init?.headers } });
    if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${path} → ${res.status}`);
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  }

  private send(path: string, method: string, body?: unknown, headers?: Record<string, string>, keepalive = false): Promise<unknown> {
    return this.sendRaw(path, method, body === undefined ? undefined : JSON.stringify(body), keepalive, headers);
  }

  /** `keepalive` lets the request outlive a page reload or close (the browser caps such bodies at 64 KiB). */
  private async sendRaw(path: string, method: string, body: string | undefined, keepalive: boolean, headers?: Record<string, string>): Promise<unknown> {
    if (!this.online || (this.readonly && method !== "GET")) return null;
    try {
      return await this.json(path, { method, body, headers, ...(keepalive ? { keepalive } : {}) });
    } catch {
      return null;
    }
  }

  /** Live board, or the realistic fallback when the Desk daemon is unreachable (standalone dev). */
  async loadBoard(): Promise<{ board: Board; palette: Palette | null; live: boolean; readonly: boolean }> {
    try {
      const raw = await this.json("/v1/board");
      const { board, palette } = normalizeBoard(raw);
      this.online = true;
      this.readonly = this.readonly || (isObj(raw) && raw.readonly === true);
      return { board, palette, live: true, readonly: this.readonly };
    } catch {
      this.online = false;
      return { board: FALLBACK_BOARD, palette: null, live: false, readonly: this.readonly };
    }
  }

  /**
   * `zIndex` is the card's dense integer stack rank (0 = bottom); the server stores integers only. When only
   * stack rank shifted (`geomChanged: false`), send `{ zIndex }` alone so stale local coordinates can never
   * clobber a concurrent remote move.
   */
  patchFrame(card: Card, zIndex: number, geomChanged = true): Promise<unknown> {
    const { x, y, w, h, heightMode } = card.frame;
    // The server locks a patched `h` to `fixed` unless the mode rides along, so an `auto` card stays `auto` when moved.
    const body = geomChanged ? { x, y, w, h, zIndex, ...(heightMode ? { heightMode } : {}) } : { zIndex };
    return this.send(`/v1/cards/${encodeURIComponent(card.id)}/frame`, "PATCH", body, undefined, true);
  }

  /** A settled auto-fit height: the server writes `board.json` without a git commit, so Activity stays quiet. */
  patchAutoFitHeight(cardId: string, h: number, keepalive = false): Promise<unknown> {
    return this.send(`/v1/cards/${encodeURIComponent(cardId)}/frame`, "PATCH", { h, reason: "autofit" }, undefined, keepalive);
  }

  /** `PUT /v1/board/canvas` (human-only): every human ink shape and grouping frame; true on 200. */
  async saveCanvas(body: string, keepalive = false): Promise<boolean> {
    return (await this.sendRaw("/v1/board/canvas", "PUT", body, keepalive)) !== null;
  }

  /**
   * Replaces every edge pointing at `toCardId` (the server keys edges by their target card) via
   * `PATCH /v1/cards/:id/frame`.
   */
  async patchIncomingEdges(toCardId: string, edges: readonly Edge[]): Promise<boolean> {
    const wire = edges.filter((e) => e.to === toCardId).map(edgeWire);
    return (await this.send(`/v1/cards/${encodeURIComponent(toCardId)}/frame`, "PATCH", { edges: wire }, undefined, true)) !== null;
  }

  async postMark(draft: MarkDraft): Promise<Mark | null> {
    return toMark(await this.send("/v1/marks", "POST", { ...draft, shapes: toWireShapes(draft.shapes) }, { "Idempotency-Key": newKey() }));
  }

  /** Region mark (no card required); resolves to the server mark id (`m7`) or null when offline/rejected. */
  async postRegionMark(mark: RegionMark): Promise<string | null> {
    const saved = await this.send("/v1/marks", "POST", mark, { "Idempotency-Key": newKey() });
    return isObj(saved) && typeof saved.id === "string" ? saved.id : null;
  }

  /** Create-only card write (`If-None-Match: *`); `zIndex` is the new card's integer stack rank (top = card count). */
  async createCard(id: string, body: { kind: CardKind; title: string; content: string; frame: Frame }, zIndex: number): Promise<boolean> {
    const idempotencyKey = newKey();
    const payload = { ...body, frame: { ...body.frame, zIndex }, idempotencyKey };
    return (await this.send(`/v1/cards/${encodeURIComponent(id)}`, "PUT", payload, { "If-None-Match": "*", "Idempotency-Key": idempotencyKey })) !== null;
  }

  /** `POST /v1/cards/:id/fork`: a sibling variant to the right with a lineage edge; resolves to its id. */
  async forkCard(id: string): Promise<string | null> {
    const out = await this.send(`/v1/cards/${encodeURIComponent(id)}/fork`, "POST", { idempotencyKey: newKey() });
    return isObj(out) && typeof out.id === "string" ? out.id : null;
  }

  /** Raw image or video upload → `/a/<id>.<ext>`, or null when offline or rejected. */
  async uploadAsset(file: Blob, mimeType?: string): Promise<string | null> {
    if (!this.online || this.readonly) return null;
    try {
      const res = await fetch(`${this.base}/v1/assets`, { method: "POST", body: file, headers: { "content-type": mimeType ?? file.type } });
      const out: unknown = res.ok ? await res.json() : null;
      return isObj(out) && typeof out.url === "string" ? `${this.base}${out.url}` : null;
    } catch {
      return null;
    }
  }

  /** Sticky note → canonical `CreateMarkRequest` (works with or without a card). */
  async postNote(mark: Mark, frame: Bounds | null, keepalive = false): Promise<Mark | null> {
    const note = mark.note;
    if (!note) return null;
    const size = noteSizeWire(note);
    const body = { text: note.text, ...(note.tone ? { tone: note.tone } : {}), ...(size ? { noteSize: size } : {}), ...noteWire(mark, frame), strokes: [], shapes: [] };
    return toMark(await this.send("/v1/marks", "POST", body, { "Idempotency-Key": newKey() }, keepalive));
  }

  /** `PATCH /v1/marks/:id` (human-only) with the note's full text, tone, size (`null` clears it), and position; true on 200. */
  async updateNote(mark: Mark, frame: Bounds | null, keepalive = false): Promise<boolean> {
    const note = mark.note;
    if (!note) return false;
    const body = { text: note.text, tone: note.tone ?? "default", noteSize: noteSizeWire(note), ...noteWire(mark, frame) };
    return (await this.send(`/v1/marks/${encodeURIComponent(mark.id)}`, "PATCH", body, undefined, keepalive)) !== null;
  }

  /** `GET /v1/board/history`: board snapshots newest first, or null when offline or rejected. */
  async boardHistory(limit = 40): Promise<BoardSnapshot[] | null> {
    const out = await this.send(`/v1/board/history?limit=${limit}`, "GET");
    return isObj(out) ? toSnapshots(out.snapshots) : null;
  }

  /** `GET /v1/trace`: the board's newest agent trace steps, oldest first, or null when offline or rejected. */
  async trace(limit = 500): Promise<TraceStep[] | null> {
    const out = await this.send(`/v1/trace?limit=${limit}`, "GET");
    return isObj(out) ? toTraceSteps(out.steps) : null;
  }

  /** Human-only `POST /v1/board/restore`: brings `targetSha` back as a new snapshot; null when offline or rejected. */
  async restoreBoard(targetSha: string): Promise<{ readonly sha: string; readonly seq: number } | null> {
    const out = await this.send("/v1/board/restore", "POST", { targetSha });
    return isObj(out) && typeof out.sha === "string" ? { sha: out.sha, seq: num(out.seq, 0) } : null;
  }

  async resolveMark(id: string): Promise<boolean> {
    return (await this.send(`/v1/marks/${encodeURIComponent(id)}/resolve`, "POST", undefined, undefined, true)) !== null;
  }

  /** Human-only `POST /v1/feedback/submit`: sends unsubmitted open marks (or explicit `markIds`) as one review batch. */
  async submitFeedback(req: { readonly markIds?: readonly string[]; readonly message?: string } = {}): Promise<{
    readonly seq: number;
    readonly submittedAt: string;
    readonly markIds: readonly string[];
    readonly count: number;
  } | null> {
    const out = await this.send("/v1/feedback/submit", "POST", req);
    if (!isObj(out) || typeof out.submittedAt !== "string") return null;
    const markIds = arr(out.markIds).filter((id): id is string => typeof id === "string");
    return { seq: num(out.seq, 0), submittedAt: out.submittedAt, markIds, count: num(out.count, markIds.length) };
  }

  /** Resolves to the ingested card ids (`x-<tweetId>`), or null when offline or rejected. */
  async ingestX(url: string): Promise<string[] | null> {
    const out = await this.send("/v1/ingest/x", "POST", { refs: [url], idempotencyKey: newKey() });
    return isObj(out) ? arr(out.cards).flatMap((c) => (isObj(c) && typeof c.id === "string" ? [c.id] : [])) : null;
  }

  /** `DELETE /v1/cards/:id` (human-only); true on 200. */
  async deleteCard(id: string): Promise<boolean> {
    return (await this.send(`/v1/cards/${encodeURIComponent(id)}`, "DELETE", undefined, undefined, true)) !== null;
  }

  setPalette(palette: Palette): Promise<unknown> {
    return this.send("/v1/board/palette", "PUT", { palette }, undefined, true);
  }

  /** The card as portable Markdown; rejects when offline or missing, so a clipboard write reports the failure. */
  async cardMarkdown(card: Pick<Card, "id" | "url">): Promise<string> {
    const res = await fetch(cardMarkdownUrl(card));
    if (!res.ok) throw new Error(`markdown export → ${res.status}`);
    return res.text();
  }

  /** `POST /v1/cards/revert`: writes `targetSha`'s content as a new revision; true on 200. */
  async revertCard(cardId: string, targetSha: string): Promise<boolean> {
    return (await this.send("/v1/cards/revert", "POST", { cardId, targetSha, idempotencyKey: newKey() })) !== null;
  }

  async cardHistory(card: Card): Promise<Revision[]> {
    const raw = this.online ? await this.send(`/v1/cards/${encodeURIComponent(card.id)}/history`, "GET") : null;
    const list = isObj(raw) ? arr(raw.revisions ?? raw.history) : arr(raw);
    const revs = list.filter(isObj).map((r, i) => ({ label: str(r.label, `v${list.length - i}`), sha: str(r.sha ?? r.commit, String(i + 1)), at: optStr(r.at ?? r.timestamp) }));
    if (revs.length) return oldestFirst(revs);
    return Array.from({ length: Math.max(1, card.rev) }, (_, i) => ({ label: `v${i + 1}`, sha: String(i + 1) }));
  }

  /**
   * SSE live updates with Last-Event-ID resume, automatic recovery if a server restart closes the stream,
   * and an `onReconnect` hook so the caller catches up on anything changed while disconnected.
   */
  subscribe(
    since: number,
    onEvent: (ev: DeskEvent) => void,
    onStatus: (s: ConnectionStatus) => void,
    onReconnect?: () => void,
    transport: LiveTransport = "sse",
  ): () => void {
    if (transport === "ws") return this.subscribeSocket(since, onEvent, onStatus, onReconnect);
    if (typeof EventSource === "undefined") {
      onStatus(this.online ? "live" : "offline");
      return () => undefined;
    }
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 1000;
    let lastSeq = since;
    let openedOnce = false;
    let needsSync = !this.online;
    let disposed = false;

    const handle = (e: MessageEvent<string>): void => {
      const ev = parseStreamMessage(e.type, e.data, e.lastEventId);
      if (!ev) return;
      if (ev.seq > lastSeq) lastSeq = ev.seq;
      onEvent(ev);
    };

    const connect = (): void => {
      if (disposed) return;
      onStatus("connecting");
      const current = new EventSource(`${this.base}${boardPath(`/v1/stream?since=${lastSeq}`, this.board)}`);
      es = current;
      current.onopen = () => {
        if (disposed || es !== current) return;
        this.online = true;
        retryMs = 1000;
        onStatus("live");
        if (openedOnce || needsSync) onReconnect?.();
        openedOnce = true;
        needsSync = false;
      };
      current.onerror = () => {
        if (disposed || es !== current) return;
        needsSync = true;
        onStatus("connecting");
        if (current.readyState === EventSource.CLOSED) {
          current.close();
          es = null;
          if (retryTimer !== null) clearTimeout(retryTimer);
          const delay = retryMs;
          retryMs = Math.min(retryMs * 2, 5000);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            connect();
          }, delay);
        }
      };
      current.onmessage = handle;
      for (const t of STREAM_EVENT_TYPES) current.addEventListener(t, handle);
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      es?.close();
      es = null;
    };
  }

  /**
   * The same live feed over `GET /v1/ws` for hosts whose edge speaks WebSockets (hibernatable Durable Objects):
   * one JSON event per text frame, `?since=` resume on every reconnect, and the same backoff as SSE.
   */
  private subscribeSocket(
    since: number,
    onEvent: (ev: DeskEvent) => void,
    onStatus: (s: ConnectionStatus) => void,
    onReconnect?: () => void,
  ): () => void {
    if (typeof WebSocket === "undefined") {
      onStatus(this.online ? "live" : "offline");
      return () => undefined;
    }
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 1000;
    let lastSeq = since;
    let openedOnce = false;
    let disposed = false;

    const connect = (): void => {
      if (disposed) return;
      onStatus("connecting");
      const current = new WebSocket(websocketUrl(boardPath(`/v1/ws?since=${lastSeq}`, this.board)));
      socket = current;
      current.onopen = () => {
        if (disposed || socket !== current) return;
        this.online = true;
        retryMs = 1000;
        onStatus("live");
        if (openedOnce) onReconnect?.();
        openedOnce = true;
      };
      current.onmessage = (e: MessageEvent) => {
        const ev = parseStreamMessage("message", String(e.data), "");
        if (!ev) return;
        if (ev.seq > lastSeq) lastSeq = ev.seq;
        onEvent(ev);
      };
      current.onclose = () => {
        if (disposed || socket !== current) return;
        socket = null;
        onStatus("connecting");
        const delay = retryMs;
        retryMs = Math.min(retryMs * 2, 5000);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connect();
        }, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      socket?.close();
      socket = null;
    };
  }
}
