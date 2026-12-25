import { Schema } from "effect";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS, PRIMITIVE_KINDS, ROUGH_KINDS } from "./geo.ts";
import { AGENT_COLOR, BIND_TARGET_KINDS, LINE_ROUTINGS, SNAP_ANCHORS } from "./board-values.ts";
import { TEXT_FONT_FAMILIES } from "./text-fonts.ts";
import { cappedString, Point } from "./mark-record.ts";
import { HexColor, Edge } from "./card-edges.ts";
import { InstanceId } from "./board-ids.ts";

const OptionalFlag = Schema.optionalKey(Schema.Boolean);
const RichTextRun = Schema.Struct({
  text: cappedString(8000),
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
  id: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u))),
  kind: Schema.Literals(PRIMITIVE_KINDS),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  text: Schema.optionalKey(cappedString(500)),
  strokeStyle: Edge.fields.style,
  routing: Schema.optionalKey(Schema.Literals(LINE_ROUTINGS)),
  fillStyle: Schema.optionalKey(Schema.Literals(FILL_STYLES)),
  ...TextStyleFields,
  ...LineStyleFields,
  color: HexColor,
  author: InstanceId,
});
export type AgentPrimitive = typeof AgentPrimitive.Type;

export const ShapeId = Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, 128)));

export const SectionAnchor = Schema.Struct({
  selector: cappedString(240),
  textSnippet: Schema.optionalKey(cappedString(160)),
  offsetX: Schema.Finite,
  offsetY: Schema.Finite,
  fallbackDocX: Schema.Finite,
  fallbackDocY: Schema.Finite,
  fitPadding: Schema.optionalKey(Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 200 })))),
});

export const AnnotationId = Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u)));

const Membership = {
  annotation: Schema.optionalKey(
    Schema.Struct({
      id: AnnotationId,
      kind: Schema.Literals(["callout", "highlight"]),
      partId: ShapeId,
      cardIds: Schema.Array(ShapeId).pipe(Schema.check(Schema.isMaxLength(50))),
    }),
  ),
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
  color: Schema.optionalKey(cappedString(64)),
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
  label: Schema.optionalKey(cappedString(500)),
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
  text: cappedString(8000),
  size: Schema.Finite,
  ...TextStyleFields,
});

export const CanvasShape = Schema.Union([CanvasStroke, CanvasRough, CanvasText]);
export type CanvasShape = typeof CanvasShape.Type;

export const CanvasFrame = Schema.Struct({
  ...Membership,
  clip: OptionalFlag,
  id: ShapeId,
  name: cappedString(200),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
});
export type CanvasFrame = typeof CanvasFrame.Type;
