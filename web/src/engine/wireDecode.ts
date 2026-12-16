import { parsePropView } from "./cardProps";
import { DESK_EVENT_TYPES } from "../../../src/domain/eventTypes";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS, PRIMITIVE_KINDS, ROUGH_KINDS, STROKE_STYLES } from "../../../src/domain/geo";
import { cappedStyles, isSafeMediaUrl, toRect } from "./bridge";
import { isObj, type Loose } from "./loose";
import { clampNoteSize, isTone, noteOffsetFromWire, noteSizeField, type NoteSize } from "./notes";
import type {
  AgentPrimitive,
  AgentPrimitiveKind,
  ArrowBinding,
  ArrowStyle,
  Board,
  Bounds,
  CanvasFrame,
  Card,
  CardKind,
  Edge,
  FillStyle,
  Frame,
  HeightMode,
  ImageContent,
  InkPoint,
  InkShape,
  LineRange,
  LineRouting,
  Mark,
  MarkElement,
  MarkNoteData,
  MarkReply,
  MarkStatus,
  MarkTargetKind,
  MarkTargetRef,
  Palette,
  Point,
  RoughKind,
  RichTextRun,
  TextStyle,
  LineStyle,
  SectionAnchor,
  SnapAnchor,
  XMedia,
  XPost,
  XSnapshot,
} from "../types";
import { BIND_TARGET_KINDS, PALETTES, SNAP_ANCHORS, TEXT_FONT_FAMILIES } from "../types";

const AGENT_COBALT = "#2f3cff";

export interface DeskEvent {
  readonly seq: number;
  readonly type: string;
  readonly data: Loose;
}

export interface FocusTarget {
  readonly cardId: string | null;
  readonly bounds: Bounds | null;
}

export const CARD_EVENTS: ReadonlySet<string> = new Set([
  "card.created",
  "card.updated",
  "card.written",
  "card.reverted",
]);
export const FRAME_EVENTS: ReadonlySet<string> = new Set(["card.frame", "card.placed"]);
export const MARK_EVENTS: ReadonlySet<string> = new Set([
  "mark.created",
  "mark.updated",
  "mark.acked",
  "mark.replied",
  "mark.resolved",
]);

/** Subscribe to the server catalog plus names used by older streams. */
export const STREAM_EVENT_TYPES = [
  ...DESK_EVENT_TYPES,
  "card.created",
  "card.updated",
  "card.frame",
  "mark.replied",
  "board.palette",
];

const CARD_KINDS: readonly CardKind[] = [
  "html",
  "md",
  "diff",
  "shader",
  "x-post",
  "image",
  "code",
  "terminal",
  "json",
  "trace",
];
const MARK_STATUSES: readonly MarkStatus[] = ["open", "seen", "working", "addressed", "resolved"];
const ACK_PRECEDENCE: readonly MarkStatus[] = ["seen", "working", "addressed"];
const HEIGHT_MODES: readonly HeightMode[] = ["auto", "fixed"];
const TARGET_KINDS: readonly MarkTargetKind[] = ["card", "shape", "frame", "edge", "primitive"];
const ROUTINGS: readonly LineRouting[] = ["straight", "curved", "elbow"];

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function isPalette(value: unknown): value is Palette {
  return PALETTES.includes(value as Palette);
}

/** Stable client id for a server edge, which is identified only by its endpoints. */
export function edgeId(from: string, to: string): string {
  return `${from}->${to}`;
}

/** Server edge body: endpoints plus whichever look fields are set. */
export function edgeWire(edge: Edge): Record<string, unknown> {
  const wire: Record<string, unknown> = { from: edge.from, to: edge.to };
  if (edge.style) wire.style = edge.style;
  if (edge.routing) wire.routing = edge.routing;
  if (edge.color) wire.color = edge.color;
  if (edge.bend) {
    wire.bend = {
      dx: Math.round(edge.bend.x * 100) / 100,
      dy: Math.round(edge.bend.y * 100) / 100,
    };
  }
  return wire;
}

export function normalizeBoard(json: unknown): { board: Board; palette: Palette | null } {
  const payload = isObj(json) ? json : {};
  const cards = rankByZIndex(toArray(payload.cards));
  const edges = decodeEdges(toArray(payload.links ?? payload.edges));
  const rawMarks = toArray(payload.marks);
  const marks = rawMarks.map(toMark).filter((mark): mark is Mark => mark !== null);
  const standaloneInk = toArray(payload.ink).flatMap((rawShape) => {
    const decoded = toInkShape(rawShape);
    return decoded ? [decoded] : [];
  });
  const ink = uniqueById([...standaloneInk, ...rawMarks.flatMap(markShapes)]);
  const frames = uniqueById(
    toArray(payload.frames).flatMap((rawFrame) => {
      const decoded = toCanvasFrame(rawFrame);
      return decoded ? [decoded] : [];
    }),
  );
  const primitives = toArray(payload.primitives)
    .map(toPrimitive)
    .filter((primitive): primitive is AgentPrimitive => primitive !== null);
  const board: Board = {
    cards,
    frames,
    edges,
    marks,
    ink,
    primitives,
    seq: readNumber(payload.seq, 0),
  };
  return { board, palette: isPalette(payload.palette) ? payload.palette : null };
}

/** `viewport.focus` payload, or null when the event names neither a card nor a region. */
export function focusTargetOf(event: DeskEvent): FocusTarget | null {
  if (event.type !== "viewport.focus") return null;
  const focus = isObj(event.data.focus) ? event.data.focus : event.data;
  const cardId = readString(focus.cardId, "") || null;
  const bounds = toBounds(focus.bounds);
  return cardId || bounds ? { cardId, bounds } : null;
}

export function parseStreamMessage(
  type: string,
  data: string,
  lastEventId: string,
): DeskEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (!isObj(parsed)) return null;
    const seq = readNumber(parsed.seq, Number(lastEventId) || 0);
    const eventType = readString(parsed.type, type);
    const eventData = isObj(parsed.data) ? parsed.data : parsed;
    return { seq, type: eventType, data: eventData };
  } catch {
    return null;
  }
}

/** First lines of an X Article as plain text: Markdown markers and link targets dropped. */
function articleExcerpt(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+|^[-*>]\s+|^\d+[.)]\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export function toXPost(value: unknown): XPost | undefined {
  if (!isObj(value)) return undefined;
  const authorObj = isObj(value.author) ? value.author : {};
  const quoteObj = isObj(value.quote) ? value.quote : null;
  const quoteAuthor = quoteObj && isObj(quoteObj.author) ? quoteObj.author : {};
  const articleObj = isObj(value.article) ? value.article : null;
  const handle = readString(authorObj.handle ?? authorObj.screen_name ?? value.authorHandle, "");
  const name = readString(authorObj.name ?? value.authorName, handle);
  const articleTitle = articleObj ? readString(articleObj.title, "") : optionalString(value.articleTitle);
  const articleMarkdown = articleObj ? optionalString(articleObj.markdown) : optionalString(value.articleMarkdown);
  const excerpt = articleObj
    ? readString(articleObj.excerpt ?? articleObj.preview_text, "")
    : articleExcerpt(articleMarkdown ?? "");
  const snapshot = toXSnapshot(value);
  const media = toArray(value.media).flatMap(toXMedia);
  const quoteText = quoteObj ? readString(quoteObj.text, "") : optionalString(value.quoteText);
  const rawText = readString(value.text, "");

  const rawAvatar = optionalString(authorObj.avatarUrl ?? authorObj.avatar_url);
  const avatarUrl = rawAvatar !== undefined && isSafeMediaUrl(rawAvatar) ? rawAvatar : undefined;

  return {
    url: readString(value.url, ""),
    author: { name, handle, avatarUrl },
    text: articleTitle ? withoutArticleLink(rawText) : rawText,
    createdAt: optionalString(value.createdAt ?? value.created_at),
    quote: quoteText ? buildQuote(quoteAuthor, quoteText) : undefined,
    article: articleTitle ? buildArticle(articleTitle, excerpt, articleMarkdown) : undefined,
    mediaUrls: toArray(value.mediaUrls).filter(isHttpUrl),
    ...(media.length > 0 ? { media } : {}),
    ...(snapshot ? { snapshot } : {}),
  };
}

/** Image card JSON content: `{ url, alt, naturalWidth, naturalHeight, caption? }`. */
export function toImage(value: unknown): ImageContent | undefined {
  if (!isObj(value) || typeof value.url !== "string" || !isSafeMediaUrl(value.url)) return undefined;
  const naturalWidth = readNumber(value.naturalWidth, 0);
  const naturalHeight = readNumber(value.naturalHeight, 0);
  const caption = readString(value.caption, "").trim();
  return {
    url: value.url,
    alt: readString(value.alt, ""),
    ...(naturalWidth > 0 && naturalHeight > 0 ? { naturalWidth, naturalHeight } : {}),
    ...(caption ? { caption } : {}),
  };
}

/** Stack order comes from the wire's integer `zIndex` (see `rankByZIndex`); a known card keeps its local order. */
export function toCard(value: unknown, previous?: Card): Card | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  const frameSource = isObj(value.frame) ? value.frame : value;
  return {
    id: value.id,
    kind: pickFrom(value.kind, CARD_KINDS, previous?.kind ?? "html"),
    title: readString(value.title ?? value.name, previous?.title ?? value.id),
    rev: readNumber(value.rev, previous?.rev ?? 1),
    frame: toFrame(frameSource, previous?.frame),
    order: previous?.order ?? 0,
    url: optionalString(value.url) ?? previous?.url,
    pngUrl: optionalString(value.pngUrl) ?? previous?.pngUrl,
    x: toXPost(value.x ?? value.post) ?? previous?.x,
    image: toImage(value.image) ?? previous?.image,
  };
}

/** A wire `lineRange` with positive integer bounds in order, else undefined. */
export function toLineRange(value: unknown): LineRange | undefined {
  if (!isObj(value)) return undefined;
  const { start, end } = value;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isInteger(start) ||
    !Number.isInteger(end)
  ) {
    return undefined;
  }
  return start >= 1 && end >= start ? { start, end } : undefined;
}

/** `cardId: null` (or `""`) with no `target.ref` is a free-floating sticky note. */
export function toMark(value: unknown): Mark | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  const target = isObj(value.target) ? value.target : {};
  const cardId = readString(value.cardId ?? target.cardId, "") || null;
  const targetRef = toTargetRef(target.ref ?? value.targetRef, cardId);
  const element = toElement(target.element ?? value.element);
  const replies = toReplies(value);
  const lineRange = toLineRange(value.lineRange);
  const submittedAtField =
    typeof value.submittedAt === "string" || value.submittedAt === null
      ? { submittedAt: value.submittedAt }
      : {};

  return {
    id: value.id,
    label: readString(value.label, `#${value.id}`),
    cardId,
    status: displayedStatus(value),
    note: toNote(value, targetRef),
    // Always present, so merging a detached server mark over a pinned local one clears the stale ref.
    targetRef: targetRef ?? undefined,
    ...(replies.length > 0 ? { replies } : {}),
    ...(element ? { element } : {}),
    ...(lineRange ? { lineRange } : {}),
    ...submittedAtField,
    ...agentAuthor(value),
  };
}

export function toPrimitive(value: unknown): AgentPrimitive | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  if (!PRIMITIVE_KINDS.includes(value.kind as AgentPrimitiveKind)) return null;
  const color =
    typeof value.color === "string" && HEX_COLOR.test(value.color) ? value.color : AGENT_COBALT;
  return {
    id: value.id,
    kind: value.kind as AgentPrimitiveKind,
    x: readNumber(value.x, 0),
    y: readNumber(value.y, 0),
    w: readNumber(value.w, 0),
    h: readNumber(value.h, 0),
    color,
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...strokeStyleField(value.strokeStyle),
    ...(ROUTINGS.includes(value.routing as LineRouting)
      ? { routing: value.routing as LineRouting }
      : {}),
    ...(FILL_STYLES.includes(value.fillStyle as FillStyle)
      ? { fillStyle: value.fillStyle as FillStyle }
      : {}),
    ...textStyle(value),
    ...lineStyle(value),
  };
}

export function markShapes(value: unknown): InkShape[] {
  if (!isObj(value) || typeof value.id !== "string") return [];
  const markId = value.id;
  return toArray(value.shapes).flatMap((rawShape) => {
    const shape = toInkShape(rawShape);
    return shape ? [{ ...shape, markId }] : [];
  });
}

/** One validated ink shape from the wire (`board.ink` or a mark's shapes), or null when malformed. */
export function toInkShape(value: unknown): InkShape | null {
  if (!isObj(value) || typeof value.id !== "string" || !value.id || !isFiniteNumber(value.seed)) {
    return null;
  }
  const base = { id: value.id, seed: value.seed, ...inkExtras(value), ...membership(value) };
  if (
    value.kind === "stroke" &&
    Array.isArray(value.points) &&
    value.points.every(isInkPoint) &&
    isFiniteNumber(value.size)
  ) {
    return {
      ...base,
      kind: "stroke",
      ...(typeof value.highlighter === "boolean" ? { highlighter: value.highlighter } : {}),
      points: value.points.map(([x, y, pressure]) => [x, y, pressure] as const),
      size: value.size,
    };
  }
  if (
    value.kind === "text" &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    typeof value.text === "string" &&
    isFiniteNumber(value.size)
  ) {
    return {
      ...base,
      kind: "text",
      x: value.x,
      y: value.y,
      text: value.text,
      size: value.size,
      ...textStyle(value),
    };
  }
  const { x1, y1, x2, y2 } = value;
  if (
    !ROUGH_KINDS.includes(value.kind as RoughKind) ||
    ![x1, y1, x2, y2].every(isFiniteNumber)
  ) {
    return null;
  }
  return {
    ...base,
    kind: value.kind as RoughKind,
    x1: x1 as number,
    y1: y1 as number,
    x2: x2 as number,
    y2: y2 as number,
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...roughExtras(value),
    ...textStyle(value),
    ...lineStyle(value),
  };
}

export function toCanvasFrame(value: unknown): CanvasFrame | null {
  if (!isObj(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  const { x, y, w, h } = value;
  if (![x, y, w, h].every(isFiniteNumber)) return null;
  return {
    id: value.id,
    name: value.name,
    ...membership(value),
    ...(typeof value.clip === "boolean" ? { clip: value.clip } : {}),
    x: x as number,
    y: y as number,
    w: w as number,
    h: h as number,
  };
}

// ── Primitive wire guards & field decoders ──────────────────────────────────

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function readNumber(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

export function readString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pickFrom<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && isSafeMediaUrl(value);
}

function isHttpsUrl(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\//.test(value);
}

function isInkPoint(point: unknown): point is InkPoint {
  return Array.isArray(point) && point.length === 3 && point.every(isFiniteNumber);
}

function isPoint(value: unknown): value is Point {
  return isObj(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function optionalStringField<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === "string" ? ({ [key]: value } as Record<K, string>) : {};
}

function optionalNumberField<K extends string>(key: K, value: unknown): Partial<Record<K, number>> {
  return isFiniteNumber(value) ? ({ [key]: value } as Record<K, number>) : {};
}

function membership(value: Loose) {
  return {
    ...(typeof value.groupId === "string" && value.groupId ? { groupId: value.groupId } : {}),
    ...(typeof value.parentId === "string" && value.parentId ? { parentId: value.parentId } : {}),
    ...(typeof value.locked === "boolean" ? { locked: value.locked } : {}),
  };
}

function lineStyle(value: Loose): LineStyle {
  const arrowheadStart = ARROWHEADS.find(h => h === value.arrowheadStart);
  const arrowheadEnd = ARROWHEADS.find(h => h === value.arrowheadEnd);
  return {
    ...(arrowheadStart && { arrowheadStart }),
    ...(arrowheadEnd && { arrowheadEnd }),
    ...(value.spline === "line" || value.spline === "cubic" ? { spline: value.spline } : {}),
    ...(Array.isArray(value.waypoints) && value.waypoints.every(isPoint) ? { waypoints: value.waypoints } : {}),
  };
}

function isRun(r: unknown): r is RichTextRun {
  return isObj(r) && typeof r.text === "string" && ["bold", "italic", "strike", "underline", "code"].every(k => r[k] === undefined || typeof r[k] === "boolean");
}

function textStyle(value: Loose): TextStyle {
  const align = TEXT_ALIGNS.find(a => a === value.align);
  const verticalAlign = TEXT_ALIGNS.find(a => a === value.verticalAlign);
  return {
    ...optionalFontFamily(value.fontFamily),
    ...(align && { align }),
    ...(verticalAlign && { verticalAlign }),
    ...(typeof value.autoSize === "boolean" ? { autoSize: value.autoSize } : {}),
    ...(typeof value.labelColor === "string" && HEX_COLOR.test(value.labelColor) ? { labelColor: value.labelColor } : {}),
    ...(Array.isArray(value.richText) && value.richText.every(isRun) ? { richText: value.richText } : {}),
  };
}

function optionalFontFamily(value: unknown) {
  const fontFamily = TEXT_FONT_FAMILIES.find((candidate) => candidate === value);
  return fontFamily ? { fontFamily } : {};
}

function toFrame(value: unknown, fallback?: Frame): Frame {
  const rawFrame = isObj(value) ? value : {};
  const frame = {
    x: readNumber(rawFrame.x, fallback?.x ?? 0),
    y: readNumber(rawFrame.y, fallback?.y ?? 0),
    w: readNumber(rawFrame.w, fallback?.w ?? 480),
    h: readNumber(rawFrame.h, fallback?.h ?? 320),
  };
  const heightMode =
    HEIGHT_MODES.find((mode) => mode === rawFrame.heightMode) ?? fallback?.heightMode;
  return heightMode ? { ...frame, heightMode } : frame;
}

function toBounds(value: unknown): Bounds | null {
  if (!isObj(value)) return null;
  const w = readNumber(value.w, 0);
  const h = readNumber(value.h, 0);
  if (w <= 0 || h <= 0) return null;
  return { x: readNumber(value.x, 0), y: readNumber(value.y, 0), w, h };
}

/** `snapshotUrl` must be a same-origin `/a/` asset so a hostile card cannot point the board at another origin. */
function toXSnapshot(value: Loose): XSnapshot | undefined {
  const url = optionalString(value.snapshotUrl);
  const width = readNumber(value.snapshotWidth, 0);
  const height = readNumber(value.snapshotHeight, 0);
  if (!url || !/^\/a\/[\w.-]+$/.test(url) || width <= 0 || height <= 0) return undefined;
  return { url, width, height };
}

/** Typed media: only https URLs, so a hostile card can never point a `<video>` at a script or data URL. */
function toXMedia(value: unknown): XMedia[] {
  if (!isObj(value) || !isHttpsUrl(value.url)) return [];
  if (value.type === "video") {
    const posterField = isHttpsUrl(value.poster) ? { poster: value.poster } : {};
    return [{ type: "video", url: value.url, ...posterField }];
  }
  return value.type === "photo" ? [{ type: "photo", url: value.url }] : [];
}

/** A post that only carries its X Article reads better without the bare `x.com/i/article/<id>` link. */
function withoutArticleLink(text: string): string {
  return text.replace(/\s*https?:\/\/(?:x|twitter)\.com\/i\/article\/\d+\s*/g, " ").trim();
}

function buildQuote(quoteAuthor: Loose, text: string) {
  return {
    author: {
      name: readString(quoteAuthor.name, "Quoted post"),
      handle: readString(quoteAuthor.handle ?? quoteAuthor.screen_name, "x"),
    },
    text,
  };
}

function buildArticle(title: string, excerpt: string, markdown: string | undefined) {
  return markdown ? { title, excerpt, markdown } : { title, excerpt };
}

/** Server marks carry a world `anchor` + `target` box; local/fallback marks carry `note: { dx, dy }` directly. */
function wireOffset(value: Loose, targetRef: MarkTargetRef | null): { dx: number; dy: number } {
  const anchor = isObj(value.anchor) ? value.anchor : {};
  const target = isObj(value.target) ? value.target : {};
  const box = {
    x: readNumber(target.x, 0),
    y: readNumber(target.y, 0),
    w: readNumber(target.w, 0),
    h: readNumber(target.h, 0),
  };
  const anchorPoint = { x: readNumber(anchor.x, 0), y: readNumber(anchor.y, 0) };
  return noteOffsetFromWire(targetRef, anchorPoint, box);
}

/** Manual note size: server marks carry `noteSize: { w, h }`, local / fallback notes carry `note.w` / `note.h`. */
function toNoteSize(value: Loose, note: Loose | null): NoteSize | null {
  const size = isObj(value.noteSize) ? value.noteSize : note;
  if (!size || typeof size.w !== "number" || typeof size.h !== "number") return null;
  return clampNoteSize({ w: size.w, h: size.h });
}

function toNote(value: Loose, targetRef: MarkTargetRef | null): MarkNoteData | undefined {
  const noteObj = isObj(value.note) ? value.note : null;
  const text = noteObj ? readString(noteObj.text, "") : optionalString(value.text);
  if (text === undefined) return undefined;
  const rawTone = noteObj?.tone ?? value.tone;
  const tone = isTone(rawTone) ? (rawTone as MarkNoteData["tone"]) : undefined;
  const offset =
    noteObj && typeof noteObj.dx === "number"
      ? { dx: readNumber(noteObj.dx, 32), dy: readNumber(noteObj.dy, 0) }
      : wireOffset(value, targetRef);
  return {
    text,
    ...offset,
    ...(tone ? { tone } : {}),
    ...noteSizeField(toNoteSize(value, noteObj)),
  };
}

function toElement(value: unknown): MarkElement | undefined {
  if (!isObj(value) || typeof value.selector !== "string" || !value.selector) return undefined;
  const styles = cappedStyles(value.styles);
  const view = parsePropView(value.view);
  return {
    selector: value.selector,
    tag: readString(value.tag, ""),
    textSnippet: readString(value.textSnippet, ""),
    outerHtmlSnippet: readString(value.outerHtmlSnippet, ""),
    ...(view ? { view } : {}),
    ...(styles ? { styles } : {}),
    ...(isObj(value.rect) ? { rect: toRect(value.rect) } : {}),
  };
}

/** An open mark shows its furthest agent ack (`seenBy`): addressed > working > seen > open. */
function displayedStatus(value: Loose): MarkStatus {
  const status = pickFrom(value.status, MARK_STATUSES, "open");
  if (status !== "open" || !isObj(value.seenBy)) return status;
  const acknowledgements = Object.values(value.seenBy);
  return ACK_PRECEDENCE.findLast((candidate) => acknowledgements.includes(candidate)) ?? "open";
}

/** Wire `target.ref`, else the card ref of a card note, else `null` for a free-floating note. */
function toTargetRef(raw: unknown, cardId: string | null): MarkTargetRef | null {
  if (
    isObj(raw) &&
    TARGET_KINDS.includes(raw.kind as MarkTargetKind) &&
    typeof raw.id === "string" &&
    raw.id
  ) {
    return { kind: raw.kind as MarkTargetKind, id: raw.id };
  }
  return cardId === null ? null : { kind: "card", id: cardId };
}

function toReply(value: unknown): MarkReply | undefined {
  if (!isObj(value) || typeof value.instance !== "string" || typeof value.body !== "string") {
    return undefined;
  }
  const body = value.body.trim();
  if (!value.instance || !body) return undefined;
  return {
    instance: value.instance,
    body,
    ...(typeof value.status === "string" ? { status: value.status } : {}),
    ...(typeof value.at === "string" ? { at: value.at } : {}),
  };
}

/** The wire `replies[]` thread; a server that predates it still sends `latestReply`. */
function toReplies(value: Loose): MarkReply[] {
  const thread = Array.isArray(value.replies) ? value.replies : [value.latestReply];
  return thread.flatMap((entry) => {
    const reply = toReply(entry);
    return reply ? [reply] : [];
  });
}

/** Agent sticky notes carry `authorKind: "agent"` and their author instance; human marks carry neither. */
function agentAuthor(value: Loose): Pick<Mark, "authorKind" | "author"> {
  if (value.authorKind !== "agent") return {};
  const authorField = typeof value.author === "string" && value.author ? { author: value.author } : {};
  return { authorKind: "agent", ...authorField };
}

/** A well-formed DOM section anchor, or null when malformed. */
function toSectionAnchor(value: unknown): SectionAnchor | null {
  if (!isObj(value) || typeof value.selector !== "string" || !value.selector) return null;
  if (![value.offsetX, value.offsetY, value.fallbackDocX, value.fallbackDocY].every(isFiniteNumber)) {
    return null;
  }
  const snippetField =
    typeof value.textSnippet === "string" && value.textSnippet
      ? { textSnippet: value.textSnippet }
      : {};
  return {
    selector: value.selector,
    ...snippetField,
    offsetX: value.offsetX as number,
    offsetY: value.offsetY as number,
    fallbackDocX: value.fallbackDocX as number,
    fallbackDocY: value.fallbackDocY as number,
    ...optionalNumberField("fitPadding", value.fitPadding),
  };
}

function inkExtras(value: Loose) {
  const sectionAnchor = toSectionAnchor(value.sectionAnchor);
  return {
    ...optionalStringField("markId", value.markId),
    ...optionalStringField("cardId", value.cardId),
    ...(sectionAnchor ? { sectionAnchor } : {}),
    ...optionalNumberField("rotation", value.rotation),
    ...optionalStringField("color", value.color),
    ...optionalNumberField("strokeWidth", value.strokeWidth),
    ...optionalNumberField("opacity", value.opacity),
  };
}

/** A well-formed endpoint binding, or null; unknown target kinds or anchors are dropped. */
function toBinding(value: unknown): ArrowBinding | null {
  if (!isObj(value) || typeof value.targetId !== "string" || !value.targetId) return null;
  const targetKind = BIND_TARGET_KINDS.find((kind) => kind === value.targetKind);
  const anchor = SNAP_ANCHORS.find((candidate): candidate is SnapAnchor => candidate === value.anchor);
  return targetKind && anchor ? { targetKind, targetId: value.targetId, anchor } : null;
}

function optionalBindingField<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, ArrowBinding>> {
  const binding = toBinding(value);
  return binding ? ({ [key]: binding } as Record<K, ArrowBinding>) : {};
}

/** `fillStyle` from the wire; a board saved before fill styles carries `fill: true`, which meant hachure. */
function toFillStyle(value: Loose): FillStyle | undefined {
  if (FILL_STYLES.includes(value.fillStyle as FillStyle)) return value.fillStyle as FillStyle;
  return value.fill === true ? "hachure" : undefined;
}

function strokeStyleField(value: unknown) {
  const strokeStyle = STROKE_STYLES.find((style) => style === value);
  return strokeStyle ? { strokeStyle } : {};
}

function roughExtras(value: Loose) {
  const fillStyle = toFillStyle(value);
  return {
    ...(fillStyle ? { fillStyle } : {}),
    ...(isPoint(value.curve) ? { curve: { x: value.curve.x, y: value.curve.y } } : {}),
    ...(ROUTINGS.includes(value.routing as LineRouting)
      ? { routing: value.routing as LineRouting }
      : {}),
    ...strokeStyleField(value.strokeStyle),
    ...optionalBindingField("startBinding", value.startBinding),
    ...optionalBindingField("endBinding", value.endBinding),
  };
}

/** First shape per id wins, so a legacy mark-shape echo of a persisted ink shape never duplicates it. */
function uniqueById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** Sorts cards by the wire's integer `zIndex` (stable for ties) and numbers them densely in that order. */
function rankByZIndex(rawCards: readonly unknown[]): Card[] {
  const ranked = rawCards.flatMap((rawCard) => {
    const card = toCard(rawCard);
    if (!card || !isObj(rawCard)) return [];
    const frame = isObj(rawCard.frame) ? rawCard.frame : rawCard;
    return [{ card, zIndex: readNumber(frame.zIndex, 0) }];
  });
  return ranked
    .toSorted((left, right) => left.zIndex - right.zIndex)
    .map(({ card }, order) => ({ ...card, order }));
}

function edgeLook(
  rawEdge: Record<string, unknown>,
): Pick<Edge, "style" | "routing" | "color" | "bend"> {
  const rawBend = isObj(rawEdge.bend) ? rawEdge.bend : null;
  return {
    ...(STROKE_STYLES.includes(rawEdge.style as ArrowStyle)
      ? { style: rawEdge.style as ArrowStyle }
      : {}),
    ...(ROUTINGS.includes(rawEdge.routing as LineRouting)
      ? { routing: rawEdge.routing as LineRouting }
      : {}),
    ...(typeof rawEdge.color === "string" && HEX_COLOR.test(rawEdge.color)
      ? { color: rawEdge.color }
      : {}),
    ...(rawBend && isFiniteNumber(rawBend.dx) && isFiniteNumber(rawBend.dy)
      ? { bend: { x: rawBend.dx, y: rawBend.dy } }
      : {}),
  };
}

function decodeEdges(rawEdges: readonly unknown[]): Edge[] {
  return rawEdges
    .filter(isObj)
    .map((rawEdge) => {
      const from = readString(rawEdge.from ?? rawEdge.source, "");
      const to = readString(rawEdge.to ?? rawEdge.target, "");
      return { id: readString(rawEdge.id, edgeId(from, to)), from, to, ...edgeLook(rawEdge) };
    })
    .filter((edge) => edge.from && edge.to);
}
