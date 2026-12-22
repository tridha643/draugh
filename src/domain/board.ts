import { AGENT_SCOPES } from "./permissions.ts";
import { createHash } from "node:crypto";
import { Option, Schema } from "effect";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS, PRIMITIVE_KINDS, ROUGH_KINDS, STROKE_STYLES } from "./geo.ts";
import {
  AGENT_COLOR,
  BIND_TARGET_KINDS,
  CARD_KINDS,
  HEIGHT_MODES,
  HEX_COLOR_RE,
  LINE_ROUTINGS,
  MARK_TARGET_KINDS,
  MARK_TONES,
  NOTE_SIZE_BOUNDS,
  PALETTES,
  SNAP_ANCHORS,
} from "./board-values.ts";
import { TEXT_FONT_FAMILIES } from "./text-fonts.ts";

export const CardKind = Schema.Literals(CARD_KINDS);
export type CardKind = typeof CardKind.Type;

export const HTML_KITS = ["issues", "slides"] as const;
const HtmlKit = Schema.Literals(HTML_KITS);
export type HtmlKit = typeof HtmlKit.Type;
export const HtmlKits = Schema.Array(HtmlKit);

export const resolveCardTitle = (id: CardId, title: string | undefined, current: string | undefined): string =>
  title ?? current ?? id;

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

export const DIFF_LAYOUTS = ["unified", "split"] as const;
export type DiffLayout = (typeof DIFF_LAYOUTS)[number];

const LANGUAGE_RE = /^[a-z0-9][a-z0-9+#._-]{0,39}$/i;
const metaFields = {
  language: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isPattern(LANGUAGE_RE)))),
  filename: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 240)))),
  lineStart: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })))),
  cols: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 20, maximum: 400 })))),
  diffLayout: Schema.optionalKey(Schema.Literals(DIFF_LAYOUTS)),
};

export const CardMeta = Schema.Struct(metaFields);
export type CardMeta = typeof CardMeta.Type;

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

export const Palette = Schema.Literals(PALETTES);
export type Palette = typeof Palette.Type;

export const SCOPES = [...AGENT_SCOPES, "ingest", "webhooks"] as const;
export const Scope = Schema.Literals(SCOPES);
export type Scope = typeof Scope.Type;

export const MARK_STATUSES = ["open", "resolved"] as const;
const MarkStatus = Schema.Literals(MARK_STATUSES);
export type MarkStatus = typeof MarkStatus.Type;

export const MarkTone = Schema.Literals(MARK_TONES);
export type MarkTone = typeof MarkTone.Type;

const AUTHOR_KINDS = ["human", "agent"] as const;
export const AuthorKind = Schema.Literals(AUTHOR_KINDS);
export type AuthorKind = typeof AuthorKind.Type;

export const ACK_STATUSES = ["seen", "working", "addressed"] as const;
export const AckStatus = Schema.Literals(ACK_STATUSES);
export type AckStatus = typeof AckStatus.Type;

const CARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARK_ID_RE = /^m[1-9]\d{0,11}$/;
const INSTANCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9._-]{0,63}$/;
const TWEET_ID_RE = /^\d{1,25}$/;
const BASE_VERSION_RE = /^sha256:[0-9a-f]{64}$/;

export const CardId = Schema.String.pipe(Schema.check(Schema.isPattern(CARD_ID_RE)), Schema.brand("CardId"));
export type CardId = typeof CardId.Type;

export const MarkId = Schema.String.pipe(Schema.check(Schema.isPattern(MARK_ID_RE)), Schema.brand("MarkId"));
export type MarkId = typeof MarkId.Type;

export const InstanceId = Schema.String.pipe(
  Schema.check(Schema.isPattern(INSTANCE_ID_RE)),
  Schema.brand("InstanceId"),
);
export type InstanceId = typeof InstanceId.Type;

export const TweetId = Schema.String.pipe(Schema.check(Schema.isPattern(TWEET_ID_RE)), Schema.brand("TweetId"));
export type TweetId = typeof TweetId.Type;

export const BaseVersion = Schema.String.pipe(
  Schema.check(Schema.isPattern(BASE_VERSION_RE)),
  Schema.brand("BaseVersion"),
);
export type BaseVersion = typeof BaseVersion.Type;

export const Seq = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

const Extent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)));

export const HeightMode = Schema.Literals(HEIGHT_MODES);

export const Frame = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  w: Extent,
  h: Extent,
  zIndex: Schema.Int,
  heightMode: Schema.optionalKey(HeightMode),
});
export type Frame = typeof Frame.Type;

export const EDGE_STYLES = STROKE_STYLES;

export const HexColor = Schema.String.pipe(Schema.check(Schema.isPattern(HEX_COLOR_RE)));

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

export type EdgeChange = Omit<Edge, "bend"> & { readonly bend?: Edge["bend"] | null };

const withoutNullBend = ({ bend, ...rest }: EdgeChange): Edge =>
  bend === null || bend === undefined ? rest : { ...rest, bend };

const sameEndpoints = (a: Pick<Edge, "from" | "to">, b: Pick<Edge, "from" | "to">): boolean =>
  a.from === b.from && a.to === b.to;
const sameLook = (a: Edge, b: Edge): boolean =>
  EDGE_LOOK_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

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

export const InkStroke = Schema.Struct({ id: Schema.String, points: Schema.Array(StrokePoint), size: Extent });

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

const MAX_ELEMENT_STYLES = 24;

export const PickedView = Schema.Struct({
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  props: Schema.Record(cappedText(40), Schema.Union([Schema.Boolean, Schema.Finite, cappedText(80)])).pipe(
    Schema.check(Schema.isMaxProperties(16)),
  ),
});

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

export const MarkTargetKind = Schema.Literals(MARK_TARGET_KINDS);
export type MarkTargetKind = typeof MarkTargetKind.Type;

export const MarkTargetRef = Schema.Struct({
  kind: MarkTargetKind,
  id: Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 140))),
});
export type MarkTargetRef = typeof MarkTargetRef.Type;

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

export const LineRange = Schema.Struct({ start: LineNumber, end: LineNumber });
export type LineRange = typeof LineRange.Type;

export const MarkRecord = Schema.Struct({
  id: MarkId,
  idempotencyKey: Schema.optionalKey(Schema.String),
  seq: Seq,
  feedbackSeq: Schema.optionalKey(Seq),
  author: InstanceId,
  authorKind: Schema.optionalKey(AuthorKind),
  status: MarkStatus,
  text: Schema.String,
  tone: Schema.optionalKey(MarkTone),
  noteSize: Schema.optionalKey(NoteSize),
  target: MarkTarget,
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

export const markFeedbackSeq = (mark: Pick<MarkRecord, "seq" | "feedbackSeq">): number => mark.feedbackSeq ?? mark.seq;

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

const HUMAN_COLORS: ReadonlySet<string> = new Set(["#f43f5e", "#d62839"]);
export const agentColorOf = (color: string | undefined): string =>
  color === undefined || HUMAN_COLORS.has(color.toLowerCase()) ? AGENT_COLOR : color.toLowerCase();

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

export const SectionAnchor = Schema.Struct({
  selector: cappedText(240),
  textSnippet: Schema.optionalKey(cappedText(160)),
  offsetX: Schema.Finite,
  offsetY: Schema.Finite,
  fallbackDocX: Schema.Finite,
  fallbackDocY: Schema.Finite,
  fitPadding: Schema.optionalKey(Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 200 })))),
});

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

export const CanvasStroke = Schema.Struct({
  ...CanvasShapeBase,
  kind: Schema.Literal("stroke"),
  highlighter: OptionalFlag,
  points: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])),
  size: Schema.Finite,
});

export const ArrowBinding = Schema.Struct({
  targetKind: Schema.Literals(BIND_TARGET_KINDS),
  targetId: ShapeId,
  anchor: Schema.Literals(SNAP_ANCHORS),
});
export type ArrowBinding = typeof ArrowBinding.Type;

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

export const CanvasShape = Schema.Union([CanvasStroke, CanvasRough, CanvasText]);
export type CanvasShape = typeof CanvasShape.Type;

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

type CardSummary = Omit<CardRecord, "content">;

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

export const isAllowedXUrl = (raw: string): boolean => parseAllowedXUrl(raw) !== null;

const TWEET_STATUS_PATH_RE = /^\/([A-Za-z0-9_]{1,64})\/status\/(\d+)(?:\/.*)?$/i;

export interface TweetRef {
  readonly id: TweetId;
  readonly url: string;
  readonly authorHandle: string | null;
}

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

export const forkCardId = (source: CardId, author: InstanceId, idempotencyKey: string): CardId => {
  const hash = createHash("sha256")
    .update(`${author}\u0000${idempotencyKey}`)
    .digest("hex")
    .slice(0, FORK_SUFFIX_CHARS);
  const stem = source.slice(0, 64 - FORK_SUFFIX_CHARS - 1);
  return Schema.decodeSync(CardId)(`${stem}-${hash}`);
};

export const cardExtensionForKind = (kind: CardKind): string => CARD_EXTENSIONS[kind];
