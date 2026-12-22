import {
  AGENT_COLOR,
  BIND_TARGET_KINDS,
  HEX_COLOR_RE,
  LINE_ROUTINGS,
  SNAP_ANCHORS,
  type LineRouting,
  type SnapAnchor,
} from "../../../../src/domain/board-values";
import { FILL_STYLES, PRIMITIVE_KINDS, ROUGH_KINDS } from "../../../../src/domain/geo";
import { isObj, type Loose } from "../loose";
import { isFiniteNumber, isInkPoint, isPoint, optionalNumberField, optionalStringField, readNumber, toArray } from "./wireFields";
import type {
  AgentPrimitive,
  AgentPrimitiveKind,
  ArrowBinding,
  CanvasFrame,
  FillStyle,
  InkShape,
  RoughKind,
  SectionAnchor,
} from "../../types";
import { lineStyle, textStyle, toFillStyle, strokeStyleField } from "./styleDecode";

export function toPrimitive(value: unknown): AgentPrimitive | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  if (!PRIMITIVE_KINDS.includes(value.kind as AgentPrimitiveKind)) return null;
  const color =
    typeof value.color === "string" && HEX_COLOR_RE.test(value.color) ? value.color : AGENT_COLOR;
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
    ...(LINE_ROUTINGS.includes(value.routing as LineRouting)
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

export function toInkShape(value: unknown): InkShape | null {
  if (!isObj(value) || typeof value.id !== "string" || !value.id || !isFiniteNumber(value.seed)) {
    return null;
  }
  const base = { id: value.id, seed: value.seed, ...inkExtras(value), ...membership(value) };
  return toStroke(value, base) ?? toTextShape(value, base) ?? toRoughShape(value, base);
}

type InkBase = Pick<InkShape, "id" | "seed"> & ReturnType<typeof inkExtras> & ReturnType<typeof membership>;

function toStroke(value: Loose, base: InkBase): InkShape | null {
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
  return null;
}

function toTextShape(value: Loose, base: InkBase): InkShape | null {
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
  return null;
}

function toRoughShape(value: Loose, base: InkBase): InkShape | null {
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

function membership(value: Loose) {
  return {
    ...(typeof value.groupId === "string" && value.groupId ? { groupId: value.groupId } : {}),
    ...(typeof value.parentId === "string" && value.parentId ? { parentId: value.parentId } : {}),
    ...(typeof value.locked === "boolean" ? { locked: value.locked } : {}),
  };
}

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

function roughExtras(value: Loose) {
  const fillStyle = toFillStyle(value);
  return {
    ...(fillStyle ? { fillStyle } : {}),
    ...(isPoint(value.curve) ? { curve: { x: value.curve.x, y: value.curve.y } } : {}),
    ...(LINE_ROUTINGS.includes(value.routing as LineRouting)
      ? { routing: value.routing as LineRouting }
      : {}),
    ...strokeStyleField(value.strokeStyle),
    ...optionalBindingField("startBinding", value.startBinding),
    ...optionalBindingField("endBinding", value.endBinding),
  };
}
