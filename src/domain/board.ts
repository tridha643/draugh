import { AGENT_SCOPES } from "./permissions.ts";
import { createHash } from "node:crypto";
import { Option, Schema } from "effect";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS, PRIMITIVE_KINDS, ROUGH_KINDS, STROKE_STYLES } from "./geo.ts";
import { TEXT_FONT_FAMILIES } from "./text-fonts.ts";

export const CARD_KINDS = [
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
] as const;
export const CardKind = Schema.Literals(CARD_KINDS);
export type CardKind = typeof CardKind.Type;

/** Opt-in Sideshow HTML component kits (`issues`, `slides`); ignored for non-HTML cards. */
export const HTML_KITS = ["issues", "slides"] as const;
const HtmlKit = Schema.Literals(HTML_KITS);
export type HtmlKit = typeof HtmlKit.Type;
export const HtmlKits = Schema.Array(HtmlKit);

/** A write without a title keeps the card's current one; a new card is named after its id. */
export const resolveCardTitle = (id: CardId, title: string | undefined, current: string | undefined): string =>
  title ?? current ?? id;

/** Resolves effective HTML kits on a write: deduplicated for HTML, preserved when omitted, cleared when empty or non-HTML. */
export const resolveCardKits = (
  kind: CardKind,
  next: ReadonlyArray<HtmlKit> | undefined,
  current: ReadonlyArray<HtmlKit> | undefined,
): ReadonlyArray<HtmlKit> | undefined => {
  if (kind !== "html") return undefined;
  const chosen = next ?? current;
  if (chosen === undefined || chosen.length === 0) return undefined;
  return [...new Set(chosen)];
};

/** `unified` (default) interleaves removals and additions; `split` shows before and after side by side. */
export const DIFF_LAYOUTS = ["unified", "split"] as const;
export type DiffLayout = (typeof DIFF_LAYOUTS)[number];

const LANGUAGE_RE = /^[a-z0-9][a-z0-9+#._-]{0,39}$/i;
const metaFields = {
  /** `code`: `@pierre/highlights` language id (`ts`, `python`, ...); inferred from `filename` when absent. */
  language: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isPattern(LANGUAGE_RE)))),
  /** `code`: path shown in the header, e.g. `src/app.ts`. */
  filename: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 240)))),
  /** `code`: 1-based number of the first line, so an excerpt keeps its source line numbers; absent means 1. */
  lineStart: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })))),
  /** `terminal`: render width hint in columns. */
  cols: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 20, maximum: 400 })))),
  /** `diff`: `unified` (default) or `split`. */
  diffLayout: Schema.optionalKey(Schema.Literals(DIFF_LAYOUTS)),
};

/** Per-kind render hints (`code`: language, filename, lineStart; `terminal`: cols; `diff`: diffLayout). */
export const CardMeta = Schema.Struct(metaFields);
export type CardMeta = typeof CardMeta.Type;

/** Decoding through a kind's struct keeps only that kind's fields. */
const META_BY_KIND: ReadonlyMap<CardKind, (meta: CardMeta) => CardMeta> = new Map<
  CardKind,
  (meta: CardMeta) => CardMeta
>([
  [
    "code",
    Schema.decodeUnknownSync(
      Schema.Struct({ language: metaFields.language, filename: metaFields.filename, lineStart: metaFields.lineStart }),
    ),
  ],
  ["terminal", Schema.decodeUnknownSync(Schema.Struct({ cols: metaFields.cols }))],
  ["diff", Schema.decodeUnknownSync(Schema.Struct({ diffLayout: metaFields.diffLayout }))],
]);

/** Effective render hints on a write: the kind's fields only, preserved when omitted, cleared when empty. */
export const resolveCardMeta = (
  kind: CardKind,
  next: CardMeta | undefined,
  current: CardMeta | undefined,
): CardMeta | undefined => {
  const pick = META_BY_KIND.get(kind);
  if (pick === undefined) return undefined;
  const kept = pick(next ?? current ?? {});
  return Object.keys(kept).length === 0 ? undefined : kept;
};

export const PALETTES = ["light", "peach", "black", "night"] as const;
export const Palette = Schema.Literals(PALETTES);
export type Palette = typeof Palette.Type;

export const SCOPES = [...AGENT_SCOPES, "ingest", "webhooks"] as const;
export const Scope = Schema.Literals(SCOPES);
export type Scope = typeof Scope.Type;

/** Only humans move a mark from `open` to `resolved`. */
export const MARK_STATUSES = ["open", "resolved"] as const;
const MarkStatus = Schema.Literals(MARK_STATUSES);
export type MarkStatus = typeof MarkStatus.Type;

/** Sticky-note paper tone; absent means `default`. */
export const MARK_TONES = ["default", "butter", "rose", "mist", "sage"] as const;
export const MarkTone = Schema.Literals(MARK_TONES);
export type MarkTone = typeof MarkTone.Type;

/** Who wrote a mark: the human's red pen, or an agent's cobalt sticky note. Absent on older marks means `human`. */
const AUTHOR_KINDS = ["human", "agent"] as const;
export const AuthorKind = Schema.Literals(AUTHOR_KINDS);
export type AuthorKind = typeof AuthorKind.Type;

/** Agent `seen_by` acknowledgements; agents never resolve human marks. */
export const ACK_STATUSES = ["seen", "working", "addressed"] as const;
export const AckStatus = Schema.Literals(ACK_STATUSES);
export type AckStatus = typeof AckStatus.Type;

const CARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARK_ID_RE = /^m[1-9]\d{0,11}$/;
const INSTANCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9._-]{0,63}$/;
const TWEET_ID_RE = /^\d{1,25}$/;
const BASE_VERSION_RE = /^sha256:[0-9a-f]{64}$/;

/** Board-local identifier for a card. */
export const CardId = Schema.String.pipe(Schema.check(Schema.isPattern(CARD_ID_RE)), Schema.brand("CardId"));
export type CardId = typeof CardId.Type;

/** Human mark handle, rendered as `#m1` in margin notes. */
export const MarkId = Schema.String.pipe(Schema.check(Schema.isPattern(MARK_ID_RE)), Schema.brand("MarkId"));
export type MarkId = typeof MarkId.Type;

/** Caller identity `name@label`, e.g. `tri@mac` or `codex@vps-1`. */
export const InstanceId = Schema.String.pipe(
  Schema.check(Schema.isPattern(INSTANCE_ID_RE)),
  Schema.brand("InstanceId"),
);
export type InstanceId = typeof InstanceId.Type;

export const TweetId = Schema.String.pipe(Schema.check(Schema.isPattern(TWEET_ID_RE)), Schema.brand("TweetId"));
export type TweetId = typeof TweetId.Type;

/** Content hash used as the card `If-Match` precondition: `sha256:<hex>`. */
export const BaseVersion = Schema.String.pipe(
  Schema.check(Schema.isPattern(BASE_VERSION_RE)),
  Schema.brand("BaseVersion"),
);
export type BaseVersion = typeof BaseVersion.Type;

/** Monotonic board event counter. */
export const Seq = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

const Extent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)));

/** `auto` cards grow and shrink to their content; `fixed` (and an absent mode on older boards) keep their height. */
const HEIGHT_MODES = ["auto", "fixed"] as const;
export const HeightMode = Schema.Literals(HEIGHT_MODES);
export type HeightMode = typeof HeightMode.Type;

export const Frame = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  w: Extent,
  h: Extent,
  zIndex: Schema.Int,
  heightMode: Schema.optionalKey(HeightMode),
});
export type Frame = typeof Frame.Type;

export const LINE_ROUTINGS = ["straight", "curved", "elbow"] as const;
export const EDGE_STYLES = STROKE_STYLES;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
export const HexColor = Schema.String.pipe(Schema.check(Schema.isPattern(HEX_COLOR_RE)));

/**
 * Lineage connector drawn under cards from `from` to `to`. Absent `style` is `smooth`, absent `routing` is
 * `curved`. `bend` offsets the curve's midpoint from the straight midpoint of its two card anchors, so a
 * bent edge keeps its shape while either card moves.
 */
export const Edge = Schema.Struct({
  from: CardId,
  to: CardId,
  style: Schema.optionalKey(Schema.Literals(EDGE_STYLES)),
  routing: Schema.optionalKey(Schema.Literals(LINE_ROUTINGS)),
  color: Schema.optionalKey(HexColor),
  bend: Schema.optionalKey(Schema.Struct({ dx: Schema.Finite, dy: Schema.Finite })),
});
export type Edge = typeof Edge.Type;

const EDGE_LOOK_KEYS = ["style", "routing", "color", "bend"] as const;

/** An edge as a caller sends it: `bend: null` clears a manual bend back to the auto shape; an absent `bend` keeps it. */
export type EdgeChange = Omit<Edge, "bend"> & { readonly bend?: Edge["bend"] | null };

const withoutNullBend = ({ bend, ...rest }: EdgeChange): Edge =>
  bend === null || bend === undefined ? rest : { ...rest, bend };

const sameEndpoints = (a: Pick<Edge, "from" | "to">, b: Pick<Edge, "from" | "to">): boolean =>
  a.from === b.from && a.to === b.to;
const sameLook = (a: Edge, b: Edge): boolean =>
  EDGE_LOOK_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/**
 * Edge list after connecting or disconnecting `edge`, or `null` when nothing changes. Connecting an edge that
 * already exists merges only the look fields `edge` sets, so a bare re-connect never wipes a human's styling.
 */
export const toggledEdges = (
  edges: ReadonlyArray<Edge>,
  edge: EdgeChange,
  connect: boolean,
): ReadonlyArray<Edge> | null => {
  const current = edges.find((e) => sameEndpoints(e, edge));
  if (!connect) return current === undefined ? null : edges.filter((e) => e !== current);
  if (current === undefined) return [...edges, withoutNullBend(edge)];
  const merged = withoutNullBend({ ...current, ...edge });
  return sameLook(current, merged) ? null : edges.map((e) => (e === current ? merged : e));
};

/**
 * Edge list after a write or place of card `id` that sends `next`: `id`'s inbound edges become `next`, and an
 * edge whose endpoints are already listed replaces that entry instead of duplicating it. `undefined` keeps `edges`.
 */
export const replaceIncomingEdges = (
  edges: ReadonlyArray<Edge>,
  id: CardId,
  next: ReadonlyArray<Edge> | undefined,
): ReadonlyArray<Edge> => {
  if (next === undefined) return edges;
  const out = edges.filter((e) => e.to !== id);
  for (const edge of next) {
    const at = out.findIndex((e) => sameEndpoints(e, edge));
    if (at === -1) out.push(edge);
    else out[at] = edge;
  }
  return out;
};

interface TreeEdgeViolation {
  readonly message: string;
  readonly issue: { readonly path: string; readonly message: string };
}

const addParent = (parents: Map<CardId, CardId[]>, from: CardId, to: CardId): void => {
  const list = parents.get(to);
  if (list === undefined) parents.set(to, [from]);
  else list.push(from);
};

const hasAncestor = (parents: ReadonlyMap<CardId, ReadonlyArray<CardId>>, start: CardId, target: CardId): boolean => {
  const stack: CardId[] = [start];
  const seen = new Set<CardId>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (cur === undefined || seen.has(cur)) continue;
    seen.add(cur);
    for (const parent of parents.get(cur) ?? []) stack.push(parent);
  }
  return false;
};

const checkTreeEdge = (parents: Map<CardId, CardId[]>, edge: Pick<Edge, "from" | "to">): TreeEdgeViolation | null => {
  if (edge.from === edge.to) {
    return { message: "a card cannot connect to itself", issue: { path: "to", message: "must differ from from" } };
  }
  const existing = parents.get(edge.to);
  if (existing !== undefined) {
    if (existing.includes(edge.from)) return null;
    const parent = existing[0] ?? edge.from;
    return {
      message: `lineage edges must form a tree: card ${edge.to} already has parent ${parent}`,
      issue: {
        path: "to",
        message: `card ${edge.to} already has parent ${parent}; disconnect ${parent} -> ${edge.to} first`,
      },
    };
  }
  if (hasAncestor(parents, edge.from, edge.to)) {
    return {
      message: `lineage edges must form a tree: adding ${edge.from} -> ${edge.to} creates a cycle`,
      issue: { path: "to", message: `backlink or cycle detected: ${edge.to} is already an ancestor of ${edge.from}` },
    };
  }
  addParent(parents, edge.from, edge.to);
  return null;
};

/**
 * Checks that adding `added` onto `base` keeps lineage edges a forest (tree per component):
 * no self-loops, at most one parent per card, and no cycles or backlinks.
 * Restyling an already-present `from -> to` edge is always permitted.
 */
export const validateTreeEdgeAdditions = (
  base: ReadonlyArray<Pick<Edge, "from" | "to">>,
  added: ReadonlyArray<Pick<Edge, "from" | "to">>,
): TreeEdgeViolation | null => {
  const parents = new Map<CardId, CardId[]>();
  for (const e of base) addParent(parents, e.from, e.to);
  for (const e of added) {
    const violation = checkTreeEdge(parents, e);
    if (violation !== null) return violation;
  }
  return null;
};

export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export type Point = typeof Point.Type;

/** World-unit bounds a human may drag a sticky note to; the web UI clamps to the same box. */
const NOTE_SIZE_BOUNDS = { w: { minimum: 140, maximum: 720 }, h: { minimum: 64, maximum: 900 } } as const;

/** Manually resized sticky-note box; absent means the note keeps its default width and grows with its text. */
export const NoteSize = Schema.Struct({
  w: Schema.Finite.pipe(Schema.check(Schema.isBetween(NOTE_SIZE_BOUNDS.w))),
  h: Schema.Finite.pipe(Schema.check(Schema.isBetween(NOTE_SIZE_BOUNDS.h))),
});
export type NoteSize = typeof NoteSize.Type;

const StrokePoint = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  pressure: Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
});

/** `perfect-freehand` crimson brush stroke in world coordinates. */
export const InkStroke = Schema.Struct({ id: Schema.String, points: Schema.Array(StrokePoint), size: Extent });

/** `roughjs` sketch shape; the stored `seed` keeps re-renders identical. */
export const RoughShape = Schema.Struct({
  id: Schema.String,
  shape: Schema.Literals(["rect", "ellipse", "line", "arrow"]),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  seed: Schema.Int,
  hachure: Schema.Boolean,
});

const cappedText = (max: number) => Schema.String.pipe(Schema.check(Schema.isMaxLength(max)));

/** Most computed-style entries a picked element carries. */
const MAX_ELEMENT_STYLES = 24;

/** Card revision and visible props at pick time, including an unapplied preview. */
export const PickedView = Schema.Struct({
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  props: Schema.Record(cappedText(40), Schema.Union([Schema.Boolean, Schema.Finite, cappedText(80)])).pipe(
    Schema.check(Schema.isMaxProperties(16)),
  ),
});

/**
 * DOM element picked inside a live `/s/:id` card with the inspect tool. `styles` holds a few of its live
 * computed CSS properties (`fontFamily`, `padding`, `color`, ...) and `rect` its box in the card's CSS px.
 */
export const MarkElement = Schema.Struct({
  selector: cappedText(240),
  tag: cappedText(40),
  textSnippet: cappedText(240),
  outerHtmlSnippet: cappedText(600),
  view: Schema.optionalKey(PickedView),
  styles: Schema.optionalKey(
    Schema.Record(cappedText(40), cappedText(160)).pipe(Schema.check(Schema.isMaxProperties(MAX_ELEMENT_STYLES))),
  ),
  rect: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite })),
});

export const MARK_TARGET_KINDS = ["card", "shape", "frame", "edge", "primitive"] as const;
export const MarkTargetKind = Schema.Literals(MARK_TARGET_KINDS);
export type MarkTargetKind = typeof MarkTargetKind.Type;

/** Canvas object a sticky note pins to; an `edge` id is `<from>-><to>`. */
export const MarkTargetRef = Schema.Struct({
  kind: MarkTargetKind,
  id: Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 140))),
});
export type MarkTargetRef = typeof MarkTargetRef.Type;

/**
 * World-space bounding box of a mark, optionally attached to one canvas object and one picked element.
 * `ref` names the object (absent on older marks, which pin to `cardId` alone); `cardId` is set only for
 * `card` refs, and the box is the object's bounds at write time.
 */
export const MarkTarget = Schema.Struct({
  cardId: Schema.NullOr(CardId),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  element: Schema.optionalKey(MarkElement),
  ref: Schema.optionalKey(MarkTargetRef),
});
export type MarkTarget = typeof MarkTarget.Type;

const MarkReply = Schema.Struct({
  instance: InstanceId,
  status: AckStatus,
  body: Schema.NullOr(Schema.String),
  commitSha: Schema.NullOr(Schema.String),
  at: Schema.String,
});

const LineNumber = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)));

/** 1-based inclusive source lines a code or diff review mark points at, shown as `L12–L24`. */
export const LineRange = Schema.Struct({ start: LineNumber, end: LineNumber });
export type LineRange = typeof LineRange.Type;

export const MarkRecord = Schema.Struct({
  id: MarkId,
  /** The create request's key, so a retry finds this mark. */
  idempotencyKey: Schema.optionalKey(Schema.String),
  seq: Seq,
  /** The `seq` of the last human change, set once a reply or a deleted target moves `seq` past it. */
  feedbackSeq: Schema.optionalKey(Seq),
  author: InstanceId,
  authorKind: Schema.optionalKey(AuthorKind),
  status: MarkStatus,
  text: Schema.String,
  tone: Schema.optionalKey(MarkTone),
  noteSize: Schema.optionalKey(NoteSize),
  target: MarkTarget,
  /** The target card's `rev` when the mark was saved or re-pinned; absent off cards and on older marks. */
  cardRev: Schema.optionalKey(Schema.Int),
  lineRange: Schema.optionalKey(LineRange),
  anchor: Point,
  strokes: Schema.Array(InkStroke),
  shapes: Schema.Array(RoughShape),
  replies: Schema.Array(MarkReply),
  createdAt: Schema.String,
  submittedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  resolvedAt: Schema.NullOr(Schema.String),
});
export type MarkRecord = typeof MarkRecord.Type;

/** What delivery cursors compare, so only a human's change delivers a mark again. */
export const markFeedbackSeq = (mark: Pick<MarkRecord, "seq" | "feedbackSeq">): number => mark.feedbackSeq ?? mark.seq;

export const isRetryOf = (
  request: Pick<MarkRecord, "author" | "idempotencyKey">,
  mark: Pick<MarkRecord, "author" | "idempotencyKey">,
): boolean =>
  request.idempotencyKey !== undefined &&
  request.idempotencyKey === mark.idempotencyKey &&
  request.author === mark.author;

export const markAuthorKind = (mark: Pick<MarkRecord, "authorKind">): AuthorKind => mark.authorKind ?? "human";

export const CardRecord = Schema.Struct({
  id: CardId,
  kind: CardKind,
  title: Schema.String,
  content: Schema.String,
  frame: Frame,
  baseVersion: BaseVersion,
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1))),
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
  kits: Schema.optionalKey(HtmlKits),
  meta: Schema.optionalKey(CardMeta),
});
export type CardRecord = typeof CardRecord.Type;

export { FILL_STYLES };
/** Canvas text typefaces; absent means `excalidraw` (the hand-drawn Excalifont). */
const OptionalFlag = Schema.optionalKey(Schema.Boolean);
const RichTextRun = Schema.Struct({
  text: cappedText(8000),
  bold: OptionalFlag,
  italic: OptionalFlag,
  underline: OptionalFlag,
  strike: OptionalFlag,
  code: OptionalFlag,
});
export const TextStyleFields = {
  fontFamily: Schema.optionalKey(Schema.Literals(TEXT_FONT_FAMILIES)),
  richText: Schema.optionalKey(Schema.Array(RichTextRun).pipe(Schema.check(Schema.isMaxLength(256)))),
  align: Schema.optionalKey(Schema.Literals(TEXT_ALIGNS)),
  verticalAlign: Schema.optionalKey(Schema.Literals(TEXT_ALIGNS)),
  labelColor: Schema.optionalKey(HexColor),
  autoSize: OptionalFlag,
};
export const LineStyleFields = {
  arrowheadStart: Schema.optionalKey(Schema.Literals(ARROWHEADS)),
  arrowheadEnd: Schema.optionalKey(Schema.Literals(ARROWHEADS)),
  waypoints: Schema.optionalKey(Schema.Array(Point).pipe(Schema.check(Schema.isMaxLength(4096)))),
  spline: Schema.optionalKey(Schema.Literals(["line", "cubic"])),
};

/** Agent cobalt; human crimson (`--mark-human`, `--mark-human-light`) is reserved for the human's pen. */
export const AGENT_COLOR = "#2f3cff";
const HUMAN_COLORS: ReadonlySet<string> = new Set(["#f43f5e", "#d62839"]);
/** Requested color, or agent cobalt when absent or when it would impersonate the human's crimson pen. */
export const agentColorOf = (color: string | undefined): string =>
  color === undefined || HUMAN_COLORS.has(color.toLowerCase()) ? AGENT_COLOR : color.toLowerCase();

/**
 * Structured agent canvas primitive in world units. Boxes span `x, y, w, h`; lines and arrows run
 * from `(x, y)` to `(x + w, y + h)`; `text` labels the primitive.
 */
export const AgentPrimitive = Schema.Struct({
  id: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/i))),
  kind: Schema.Literals(PRIMITIVE_KINDS),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  text: Schema.optionalKey(cappedText(500)),
  strokeStyle: Edge.fields.style,
  routing: Schema.optionalKey(Schema.Literals(LINE_ROUTINGS)),
  fillStyle: Schema.optionalKey(Schema.Literals(FILL_STYLES)),
  ...TextStyleFields,
  ...LineStyleFields,
  color: HexColor,
  author: InstanceId,
});
export type AgentPrimitive = typeof AgentPrimitive.Type;

export const ShapeId = Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 128)));

/**
 * DOM section inside a card's sandboxed document that a canvas shape is anchored to.
 * `offsetX`/`offsetY` place the shape's bounds top-left relative to the element's top-left;
 * `fallbackDocX`/`fallbackDocY` preserve document-space position if the element is removed.
 */
export const SectionAnchor = Schema.Struct({
  selector: cappedText(240),
  textSnippet: Schema.optionalKey(cappedText(160)),
  offsetX: Schema.Finite,
  offsetY: Schema.Finite,
  fallbackDocX: Schema.Finite,
  fallbackDocY: Schema.Finite,
  /**
   * Set on an anchor whose element has not been measured yet: the browser sizes the closed shape to the
   * element's live rect grown by this many units on each side, stores the measured offsets, and drops the key.
   */
  fitPadding: Schema.optionalKey(Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 200 })))),
});

/** Fields every human canvas shape shares (`web/src/types.ts` `InkBase`). */
const Membership = {
  groupId: Schema.optionalKey(ShapeId),
  parentId: Schema.optionalKey(ShapeId),
  locked: OptionalFlag,
};
export const CanvasShapeBase = {
  ...Membership,
  id: ShapeId,
  seed: Schema.Finite,
  markId: Schema.optionalKey(ShapeId),
  cardId: Schema.optionalKey(ShapeId),
  sectionAnchor: Schema.optionalKey(SectionAnchor),
  rotation: Schema.optionalKey(Schema.Finite),
  color: Schema.optionalKey(cappedText(64)),
  strokeWidth: Schema.optionalKey(Schema.Finite),
  opacity: Schema.optionalKey(Schema.Finite),
};

/** Freehand pen stroke: `[x, y, pressure]` world points. */
export const CanvasStroke = Schema.Struct({
  ...CanvasShapeBase,
  kind: Schema.Literal("stroke"),
  highlighter: OptionalFlag,
  points: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])),
  size: Schema.Finite,
});

const SNAP_ANCHORS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type SnapAnchor = (typeof SNAP_ANCHORS)[number];

/** Line / arrow endpoint glued to one of the eight perimeter ports of a card, frame, or closed shape. */
export const ArrowBinding = Schema.Struct({
  targetKind: Schema.Literals(["card", "shape", "frame"]),
  targetId: ShapeId,
  anchor: Schema.Literals(SNAP_ANCHORS),
});
export type ArrowBinding = typeof ArrowBinding.Type;

/** Closed shape or connector spanning `(x1, y1)` to `(x2, y2)`. Only connectors use `curve` and `routing`. */
export const CanvasRough = Schema.Struct({
  ...CanvasShapeBase,
  ...TextStyleFields,
  ...LineStyleFields,
  kind: Schema.Literals(ROUGH_KINDS),
  label: Schema.optionalKey(cappedText(500)),
  x1: Schema.Finite,
  y1: Schema.Finite,
  x2: Schema.Finite,
  y2: Schema.Finite,
  fill: Schema.optionalKey(Schema.Boolean),
  fillStyle: Schema.optionalKey(Schema.Literals(FILL_STYLES)),
  curve: Schema.optionalKey(Point),
  routing: Schema.optionalKey(Schema.Literals(LINE_ROUTINGS)),
  strokeStyle: Edge.fields.style,
  startBinding: Schema.optionalKey(ArrowBinding),
  endBinding: Schema.optionalKey(ArrowBinding),
});

export const CanvasText = Schema.Struct({
  ...CanvasShapeBase,
  kind: Schema.Literal("text"),
  x: Schema.Finite,
  y: Schema.Finite,
  text: cappedText(8000),
  size: Schema.Finite,
  ...TextStyleFields,
});

/** Human canvas shape drawn in the web UI; stored in the board state so it survives reloads. */
export const CanvasShape = Schema.Union([CanvasStroke, CanvasRough, CanvasText]);
export type CanvasShape = typeof CanvasShape.Type;

/** Human-named architectural grouping frame drawn under cards and ink. */
export const CanvasFrame = Schema.Struct({
  ...Membership,
  clip: OptionalFlag,
  id: ShapeId,
  name: cappedText(200),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
});
export type CanvasFrame = typeof CanvasFrame.Type;

export const BoardState = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  seq: Seq,
  palette: Palette,
  cards: Schema.Array(CardRecord),
  marks: Schema.Array(MarkRecord),
  edges: Schema.Array(Edge),
  agentPrimitives: Schema.Array(AgentPrimitive),
  canvasShapes: Schema.Array(CanvasShape),
  canvasFrames: Schema.Array(CanvasFrame),
});
export type BoardState = typeof BoardState.Type;

/** Card metadata stored in the board row without its `draugh_bodies` content. */
type CardSummary = Omit<CardRecord, "content">;

/** Board state without card bodies: everything needed for lists, marks, annotations, workspace, and feed views. */
export interface BoardSummary extends Omit<BoardState, "cards"> {
  readonly cards: ReadonlyArray<CardSummary>;
}

export const parseCardId = (raw: string): CardId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(CardId)(raw.trim()));

export const parseMarkId = (raw: string): MarkId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(MarkId)(raw.trim().replace(/^#/, "")));

export const parseInstanceId = (raw: string): InstanceId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(InstanceId)(raw.trim().toLowerCase()));

const parseTweetId = (raw: string): TweetId | null => Option.getOrNull(Schema.decodeUnknownOption(TweetId)(raw));

export const baseVersionOf = (content: string): BaseVersion =>
  Schema.decodeSync(BaseVersion)(`sha256:${createHash("sha256").update(content).digest("hex")}`);

/** Allowlisted HTTPS hosts for X-post ingestion and browser capture. */
const ALLOWED_X_HOSTS: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "mobile.x.com",
  "fxtwitter.com",
  "api.fxtwitter.com",
  "publish.twitter.com",
]);

const parseAllowedXUrl = (raw: string): URL | null => {
  const url = URL.parse(raw);
  if (url === null || url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  return ALLOWED_X_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
};

/** True only for `https:` URLs on an allowlisted X/Twitter host with no userinfo or custom port. */
export const isAllowedXUrl = (raw: string): boolean => parseAllowedXUrl(raw) !== null;

const TWEET_STATUS_PATH_RE = /^\/([A-Za-z0-9_]{1,64})\/status\/(\d+)(?:\/.*)?$/i;

export interface TweetRef {
  readonly id: TweetId;
  readonly url: string;
  readonly authorHandle: string | null;
}

/** Accepts an allowlisted `https:` X/Twitter status URL or a bare numeric snowflake. */
export const parseTweetRef = (input: string): TweetRef | null => {
  const trimmed = input.trim();
  const bare = parseTweetId(trimmed);
  if (bare !== null) return { id: bare, url: `https://x.com/i/status/${bare}`, authorHandle: null };
  const url = parseAllowedXUrl(trimmed);
  if (url === null) return null;
  const match = TWEET_STATUS_PATH_RE.exec(url.pathname);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const id = parseTweetId(match[2]);
  return id === null ? null : { id, url: `https://x.com/${match[1]}/status/${id}`, authorHandle: match[1] };
};

const CARD_EXTENSIONS = {
  html: "html",
  md: "md",
  diff: "diff",
  shader: "glsl",
  "x-post": "x.json",
  image: "image.json",
  code: "code.txt",
  terminal: "term.txt",
  json: "json",
  trace: "trace.json",
} satisfies Record<CardKind, string>;

const FORK_SUFFIX_CHARS = 6;

/** Deterministic fork id (`<source>-<hash>`) so a retried `fork_card` with the same key replays instead of duplicating. */
export const forkCardId = (source: CardId, author: InstanceId, idempotencyKey: string): CardId => {
  const hash = createHash("sha256")
    .update(`${author}\u0000${idempotencyKey}`)
    .digest("hex")
    .slice(0, FORK_SUFFIX_CHARS);
  const stem = source.slice(0, 64 - FORK_SUFFIX_CHARS - 1);
  return Schema.decodeSync(CardId)(`${stem}-${hash}`);
};

/** Legacy import extension for `.board/cards/<id>.<ext>`; image cards store asset metadata, and trace cards a `TraceDocument`. */
export const cardExtensionForKind = (kind: CardKind): string => CARD_EXTENSIONS[kind];
