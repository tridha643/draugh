import type { ArrowBinding, CanvasFrame, CanvasShape } from "./canvas-shapes.ts";
import type { Scene } from "./placement.ts";
import { freshId, shapeSeed } from "./canvas.ts";

// why: duplicated canvas items keep their fields but get new ids.
export const annotationOf = (item: CanvasShape | CanvasFrame) =>
  item.annotation?.partId === item.id ? item.annotation : undefined;

export const freshAnnotationId = (board: Scene) => {
  const taken = new Set<string>();
  for (const { id } of [...board.canvasShapes, ...board.canvasFrames]) {
    taken.add(id);
    taken.add(id.replace(/-(label|box|arrow|section)$/, ""));
  }
  return freshId("an-", taken);
};

const legacyLabel = (id: string, start: string, byId: ReadonlyMap<string, CanvasShape>) => {
  const label = byId.get(`${id}-label`);
  if (label?.kind !== "text") return;
  if (start === label.id) return [label];
  const box = byId.get(`${id}-box`);
  if (box?.kind === "rect" && start === box.id) return [box, label];
};

const legacySection = (id: string, end: ArrowBinding, byId: ReadonlyMap<string, CanvasShape>) => {
  if (end.targetKind !== "shape" || end.targetId !== `${id}-section`) return;
  const section = byId.get(end.targetId);
  if (section?.kind === "rect" && section.sectionAnchor && section.cardId) return section;
};

// why: only the bound parts of a legacy callout can be distinguished from independent drawings.
const legacyParts = (arrow: CanvasShape, byId: ReadonlyMap<string, CanvasShape>) => {
  if (arrow.kind !== "arrow" || arrow.startBinding?.targetKind !== "shape" || !arrow.endBinding) return;
  const id = arrow.id.slice(0, -"-arrow".length);
  const parts = legacyLabel(id, arrow.startBinding.targetId, byId);
  if (!parts) return;
  parts.push(arrow);
  const end = arrow.endBinding;
  const section = legacySection(id, end, byId);
  if (section?.cardId) {
    parts.push(section);
    return { id, parts, cardIds: [section.cardId] };
  }
  return { id, parts, cardIds: end.targetKind === "card" ? [end.targetId] : [] };
};

export const withLegacyCallouts = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => {
  const arrows = shapes.filter(
    (s) =>
      !s.annotation &&
      s.kind === "arrow" &&
      s.id.endsWith("-arrow") &&
      s.strokeStyle === "sketchy" &&
      s.routing === "straight",
  );
  if (!arrows.length) return shapes;
  const byId = new Map(shapes.filter((s) => !s.annotation && s.seed === shapeSeed(s.id)).map((s) => [s.id, s]));
  for (const arrow of arrows) {
    if (!byId.has(arrow.id)) continue;
    const callout = legacyParts(arrow, byId);
    if (!callout) continue;
    for (const part of callout.parts) {
      const annotation = { id: callout.id, kind: "callout" as const, partId: part.id, cardIds: callout.cardIds };
      byId.set(part.id, { ...part, annotation });
    }
  }
  return shapes.map((s) => byId.get(s.id) ?? s);
};
