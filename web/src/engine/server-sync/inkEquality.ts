import type {
  AgentPrimitive,
  ArrowBinding,
  CanvasFrame,
  CanvasMembership,
  InkPoint,
  InkShape,
  LineStyle,
  RichTextRun,
  SectionAnchor,
  TextStyle,
} from "../../types";
import { sameBox, samePoint } from "../planeGeometry";
import { sameList, sameOptionalPoint } from "./valueEquality";

function sameTextRun(left: RichTextRun, right: RichTextRun): boolean {
  return (
    left.text === right.text &&
    left.bold === right.bold &&
    left.italic === right.italic &&
    left.underline === right.underline &&
    left.strike === right.strike &&
    left.code === right.code
  );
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
    sameList(a.waypoints, b.waypoints, samePoint)
  );
}

function sameTextStyle(a: TextStyle, b: TextStyle) {
  return (
    a.fontFamily === b.fontFamily &&
    a.align === b.align &&
    a.verticalAlign === b.verticalAlign &&
    a.autoSize === b.autoSize &&
    a.labelColor === b.labelColor &&
    sameList(a.richText, b.richText, sameTextRun)
  );
}

export function sameCanvasFrame(left: CanvasFrame, right: CanvasFrame): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.name === right.name &&
      sameMembership(left, right) &&
      left.clip === right.clip &&
      sameBox(left, right))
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

function sameAnchorPlace(left: SectionAnchor, right: SectionAnchor): boolean {
  return (
    left.offsetX === right.offsetX &&
    left.offsetY === right.offsetY &&
    left.fallbackDocX === right.fallbackDocX &&
    left.fallbackDocY === right.fallbackDocY &&
    left.fitPadding === right.fitPadding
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
    sameAnchorPlace(left, right)
  );
}

const sameInkPoint = (left: InkPoint, right: InkPoint): boolean =>
  left[0] === right[0] && left[1] === right[1] && left[2] === right[2];

type InkOf<Key extends PropertyKey> = Extract<InkShape, Record<Key, unknown>>;

function sameInkPaint(left: InkShape, right: InkShape): boolean {
  return (
    left.rotation === right.rotation &&
    left.color === right.color &&
    left.strokeWidth === right.strokeWidth &&
    left.opacity === right.opacity
  );
}

function sameInkBase(left: InkShape, right: InkShape): boolean {
  return (
    left.kind === right.kind &&
    left.id === right.id &&
    left.seed === right.seed &&
    sameMembership(left, right) &&
    left.markId === right.markId &&
    left.cardId === right.cardId &&
    sameInkPaint(left, right) &&
    sameSectionAnchor(left.sectionAnchor, right.sectionAnchor)
  );
}

function sameStroke(left: InkOf<"points">, right: InkOf<"points">): boolean {
  return left.highlighter === right.highlighter && left.size === right.size && sameList(left.points, right.points, sameInkPoint);
}

function sameText(left: InkOf<"text">, right: InkOf<"text">): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.text === right.text &&
    left.size === right.size &&
    sameTextStyle(left, right)
  );
}

function sameEndpoints(left: InkOf<"x1">, right: InkOf<"x1">): boolean {
  return (
    left.x1 === right.x1 &&
    left.y1 === right.y1 &&
    left.x2 === right.x2 &&
    left.y2 === right.y2 &&
    sameOptionalPoint(left.curve, right.curve) &&
    sameBinding(left.startBinding, right.startBinding) &&
    sameBinding(left.endBinding, right.endBinding)
  );
}

function sameRoughShape(left: InkOf<"x1">, right: InkOf<"x1">): boolean {
  return (
    sameEndpoints(left, right) &&
    left.label === right.label &&
    sameTextStyle(left, right) &&
    sameLineStyle(left, right) &&
    left.fillStyle === right.fillStyle &&
    left.routing === right.routing &&
    left.strokeStyle === right.strokeStyle
  );
}

export function sameInkShape(left: InkShape, right: InkShape): boolean {
  if (left === right) return true;
  if (!sameInkBase(left, right)) return false;
  if (left.kind === "stroke" && right.kind === "stroke") return sameStroke(left, right);
  if (left.kind === "text" && right.kind === "text") return sameText(left, right);
  return "x1" in left && "x1" in right && sameRoughShape(left, right);
}

export function samePrimitive(left: AgentPrimitive, right: AgentPrimitive): boolean {
  return (
    left === right ||
    (left.id === right.id && left.kind === right.kind && sameBox(left, right) && samePrimitiveLook(left, right))
  );
}

function samePrimitiveLook(left: AgentPrimitive, right: AgentPrimitive): boolean {
  return (
    left.color === right.color &&
    left.text === right.text &&
    left.strokeStyle === right.strokeStyle &&
    left.routing === right.routing &&
    left.fillStyle === right.fillStyle &&
    sameTextStyle(left, right) &&
    sameLineStyle(left, right)
  );
}
