import type { PointerEvent as ReactPointerEvent } from "react";
import { applyArrowPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import { cardAt } from "../engine/cardMoves";
import { edgeId } from "../engine/edgeGeometry";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { bindingFor } from "../engine/lineBindings";
import { buildDocumentAnchor, shapeLivesInsideCard, supportsSectionAnchor } from "../engine/sectionAnchor";
import { createSnapTargetIndex, findSnapIndexed, SNAP_RADIUS_PX, type SnapHit } from "../engine/snap";
import { snapTargets, targetKey } from "../engine/snapTargets";
import { inkParent } from "../engine/structure";
import { TLDRAW_COLORS } from "../engine/tldrawColors";
import { currentCardScrollTop } from "../primitives/liveCardFrames";
import type { Board, Card, InkShape, RoughKind, Tool } from "../types";
import type { Point } from "../../../src/domain/geo";
import { PEN_PX, SHAPE_TOOLS } from "./drawingTools";
import { NO_HITS } from "./emptyCollections";
import type { Gesture, GestureContext } from "./gestureTypes";
import { newId, newSeed } from "./newIds";

export function isShapeBigEnough(shape: InkShape, zoom: number): boolean {
  if (shape.kind === "stroke") return shape.points.length > 1;
  if (shape.kind === "text") return shape.text.length > 0;
  return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) * zoom >= 4;
}

export function materializeDraw(
  gesture: Extract<Gesture, { kind: "draw" }>,
  prefs: ArrowPrefs,
): InkShape {
  if (gesture.snapped) return gesture.snapped;
  if (gesture.drawKind === "stroke") {
    return {
      id: gesture.id,
      seed: gesture.seed,
      kind: "stroke",
      size: gesture.size,
      points: gesture.points,
      ...(gesture.highlighter ? { highlighter: true, color: TLDRAW_COLORS.yellow } : {}),
    };
  }
  const bindings = {
    ...(gesture.startHit ? { startBinding: bindingFor(gesture.startHit) } : {}),
    ...(gesture.endHit ? { endBinding: bindingFor(gesture.endHit) } : {}),
  };
  return applyArrowPrefs(
    {
      id: gesture.id,
      seed: gesture.seed,
      kind: gesture.drawKind,
      x1: gesture.x1,
      y1: gesture.y1,
      x2: gesture.x2,
      y2: gesture.y2,
      ...(gesture.fill ? { fillStyle: "hachure" as const } : {}),
      ...bindings,
    },
    prefs,
  );
}

const canFillShape = (kind: RoughKind | undefined): boolean =>
  kind === "rect" || kind === "ellipse" || kind === "diamond";

const connectableCard = (kind: RoughKind | undefined, hit: SnapHit | null): string | null =>
  kind === "arrow" && hit?.target.kind === "card" ? hit.target.id : null;

const strokeWidth = (tool: Tool): number => (tool === "highlighter" ? 18 : PEN_PX);

function startSnap(ctx: GestureContext, kind: RoughKind | undefined, world: Point) {
  if (kind !== "line" && kind !== "arrow") return { targetIndex: null, startHit: null };
  const targetIndex = createSnapTargetIndex(snapTargets(ctx.state.present()));
  const startHit = findSnapIndexed(world, targetIndex, SNAP_RADIUS_PX / ctx.camera.z);
  return { targetIndex, startHit };
}

export function startDrawGesture(
  ctx: GestureContext,
  event: ReactPointerEvent,
  world: Point,
): void {
  const roughKind = SHAPE_TOOLS[ctx.tool];
  const { targetIndex, startHit } = startSnap(ctx, roughKind, world);
  const start = startHit?.point ?? world;
  const pressure = event.pointerType === "pen" ? event.pressure : 0.5;
  const drawGesture: Extract<Gesture, { kind: "draw" }> = {
    kind: "draw",
    id: newId("ink"),
    seed: newSeed(),
    drawKind: roughKind ?? "stroke",
    recognize: ctx.tool === "autoshape",
    highlighter: ctx.tool === "highlighter",
    size: strokeWidth(ctx.tool) / ctx.camera.z,
    points: roughKind ? [] : [[world.x, world.y, pressure]],
    x1: start.x,
    y1: start.y,
    x2: start.x,
    y2: start.y,
    fill: event.altKey && canFillShape(roughKind),
    fromCard: connectableCard(roughKind, startHit),
    targetIndex,
    startHit,
    endHit: null,
  };
  ctx.showSnap(startHit ? [startHit] : NO_HITS);
  ctx.activeInk?.setDraft(materializeDraw(drawGesture, ctx.arrowPrefs));
  ctx.beginGesture(drawGesture);
}
export function applyDrawFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "draw" }>,
  world: Point,
): void {
  if (gesture.drawKind !== "stroke") {
    const excludeKey =
      gesture.startHit && targetKey(gesture.startHit.target.kind, gesture.startHit.target.id);
    gesture.endHit = gesture.targetIndex
      ? findSnapIndexed(world, gesture.targetIndex, SNAP_RADIUS_PX / ctx.camera.z, excludeKey)
      : null;
    const end = gesture.endHit?.point ?? world;
    gesture.x2 = end.x;
    gesture.y2 = end.y;
    if (gesture.targetIndex) {
      ctx.showSnap(
        [gesture.startHit, gesture.endHit].filter((hit): hit is SnapHit => hit !== null),
      );
    }
  }
  ctx.activeInk?.setDraft(materializeDraw(gesture, ctx.arrowPrefs));
}

function placeOnBoard(present: Board, shape: InkShape, hostCard: Card | null): InkShape {
  if (!hostCard) {
    const parentId = inkParent(present.frames, shape);
    return parentId ? { ...shape, parentId } : shape;
  }
  if (!supportsSectionAnchor(hostCard)) return { ...shape, cardId: hostCard.id };
  return {
    ...shape,
    cardId: hostCard.id,
    sectionAnchor: buildDocumentAnchor(shape, hostCard.frame, currentCardScrollTop(hostCard.id)),
  };
}

export function commitFinishedShape(ctx: GestureContext, shape: InkShape): void {
  const { state, camera, selection, activeInk, afterCreate, resolveAndPatchAnchor } = ctx;
  activeInk?.setDraft(null);
  if (!isShapeBigEnough(shape, camera.z)) return;
  const present = state.present();
  const bounds = inkShapeBounds(shape);
  const hitCard = cardAt(present.cards, {
    x: bounds.x + bounds.w / 2,
    y: bounds.y + bounds.h / 2,
  });
  const hostCard = hitCard && shapeLivesInsideCard(shape, hitCard.frame) ? hitCard : null;
  const placed = placeOnBoard(present, shape, hostCard);
  state.commitBoard({ ...present, ink: [...present.ink, placed] });
  if (hostCard && supportsSectionAnchor(hostCard)) resolveAndPatchAnchor(placed, hostCard);
  if (afterCreate() && placed.kind !== "text") {
    selection.setSelection(new Set());
    selection.setInkSelection(new Set([placed.id]));
  }
}

export function commitDrawGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "draw" }>,
): void {
  const endTarget = gesture.endHit?.target;
  if (gesture.fromCard && endTarget?.kind === "card" && endTarget.id !== gesture.fromCard) {
    ctx.activeInk?.setDraft(null);
    ctx.connectCards(gesture.fromCard, endTarget.id);
    if (ctx.afterCreate()) {
      ctx.selection.setSelection(new Set());
      ctx.selection.setInkSelection(new Set());
      ctx.selection.setSelectedEdge(edgeId(gesture.fromCard, endTarget.id));
    }
    return;
  }
  const draft = materializeDraw(gesture, ctx.arrowPrefs);
  const finalized = draft.kind === "stroke" ? { ...draft, points: draft.points.slice() } : draft;
  if (gesture.recognize) {
    const points = gesture.points.slice();
    void import("../engine/shapeRecognizer").then(({ recognizeShape }) => {
      const recognized = recognizeShape(points);
      commitFinishedShape(
        ctx,
        recognized ? { id: gesture.id, seed: gesture.seed, ...recognized } : finalized,
      );
    });
    return;
  }
  commitFinishedShape(ctx, finalized);
}
