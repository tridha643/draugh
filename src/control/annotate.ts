import { Effect } from "effect";
import type { AnnotateRequest, AnnotationTarget, CanvasFrameInput, CanvasShapeInput, Caller } from "../domain/api.ts";
import { freshId, textExtent } from "../domain/canvas.ts";
import type { Bounds, Size } from "../domain/geo.ts";
import {
  grownBounds,
  OPPOSITE_SIDE,
  placeBeside,
  placementObstacles,
  refBounds,
  SIDE_PORT,
  unionBounds,
  type Scene,
  type Side,
} from "../domain/placement.ts";
import type { AnnotationView } from "../domain/views.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { commitCanvas, editCanvas } from "./canvas.ts";
import { drainUserFeedback, requireScope } from "./feedback.ts";

const LABEL_SIZE = 16;
const BOX_PAD = 12;
const TITLE_GAP = 8;
const DEFAULT_PADDING = 16;
/** Size a section highlight starts at until the browser measures its element and fits it. */
const SECTION_START = { w: 160, h: 48 } as const;

type Callout = Extract<AnnotateRequest, { readonly kind: "callout" }>;
type Highlight = Extract<AnnotateRequest, { readonly kind: "highlight" }>;
type Section = Extract<AnnotationTarget, { readonly kind: "section" }>;
type ObjectRef = Exclude<AnnotationTarget, Section>;
type PlannedShape = CanvasShapeInput & { readonly id: string };
type PlannedFrame = CanvasFrameInput & { readonly id: string };

interface Plan {
  readonly shapes: ReadonlyArray<PlannedShape>;
  readonly frames: ReadonlyArray<PlannedFrame>;
  readonly side?: Side;
}

/** What a callout points at: its world bounds, the binding its arrow ends on, and any part it adds first. */
interface Pointee {
  readonly bounds: Bounds;
  readonly bind: { readonly targetKind: ObjectRef["kind"]; readonly targetId: string };
  readonly parts: ReadonlyArray<PlannedShape>;
}

type PlacedCard = Scene["cards"][number];

const findCard = (board: Scene, section: Section): Effect.Effect<PlacedCard, NotFoundError> => {
  const card = board.cards.find((c) => c.id === section.cardId);
  return card === undefined
    ? Effect.fail(new NotFoundError({ message: `card ${section.cardId} not found` }))
    : Effect.succeed(card);
};

const objectBounds = (board: Scene, ref: ObjectRef): Effect.Effect<Bounds, NotFoundError> => {
  const bounds = refBounds(board, ref);
  return bounds === null
    ? Effect.fail(new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board` }))
    : Effect.succeed(bounds);
};

/**
 * A box pinned to a DOM section of `card`: it starts in the card's top-left corner, and the browser sizes it to the
 * element's live rect grown by `padding` (`fitPadding`) and keeps it there as the card scrolls and reflows.
 */
const sectionShape = (
  id: string,
  card: PlacedCard,
  section: Section,
  padding: number,
  kind: "rect" | "ellipse",
): PlannedShape => ({
  id,
  kind,
  cardId: card.id,
  x1: card.frame.x,
  y1: card.frame.y,
  x2: card.frame.x + SECTION_START.w,
  y2: card.frame.y + SECTION_START.h,
  sectionAnchor: {
    selector: section.selector,
    ...(section.textSnippet === undefined ? {} : { textSnippet: section.textSnippet }),
    offsetX: -padding,
    offsetY: -padding,
    fallbackDocX: 0,
    fallbackDocY: 0,
    fitPadding: padding,
  },
});

const pointee = Effect.fn(function* (board: Scene, target: AnnotationTarget, sectionId: string) {
  if (target.kind !== "section") {
    const found: Pointee = {
      bounds: yield* objectBounds(board, target),
      bind: { targetKind: target.kind, targetId: target.id },
      parts: [],
    };
    return found;
  }
  const card = yield* findCard(board, target);
  const pinned: Pointee = {
    bounds: card.frame,
    bind: { targetKind: "shape", targetId: sectionId },
    parts: [sectionShape(sectionId, card, target, DEFAULT_PADDING / 2, "rect")],
  };
  return pinned;
});

const isPartOf = (id: string, base: string): boolean => id === base || id.startsWith(`${base}-`);

/** Obstacles a re-laid annotation avoids, without its own previous parts. */
const obstaclesFor = (board: Scene, base: string) =>
  placementObstacles({ ...board, canvasShapes: board.canvasShapes.filter((s) => !isPartOf(s.id, base)) });

const textShape = (id: string, x: number, top: number, text: string): PlannedShape => ({
  id,
  kind: "text",
  x,
  y: top + LABEL_SIZE,
  text,
  size: LABEL_SIZE,
});

const boxShape = (id: string, kind: "rect" | "ellipse", b: Bounds): PlannedShape => ({
  id,
  kind,
  x1: b.x,
  y1: b.y,
  x2: b.x + b.w,
  y2: b.y + b.h,
});

const padded = (size: Size, pad: number): Size => ({ w: size.w + pad * 2, h: size.h + pad * 2 });

/** Text beside the target (boxed for `style: "box"`) and a sketchy arrow bound from it to the target's facing port. */
const planCallout = Effect.fn(function* (board: Scene, req: Callout, base: string) {
  const target = yield* pointee(board, req.target, `${base}-section`);
  const inset = req.style === "box" ? BOX_PAD : 0;
  const size = padded(textExtent(req.text, LABEL_SIZE), inset);
  const { side, box } = placeBeside(target.bounds, size, obstaclesFor(board, base), req.side);
  const label = textShape(`${base}-label`, box.x + inset, box.y + inset, req.text);
  const holder = inset === 0 ? [] : [boxShape(`${base}-box`, "rect", box)];
  /** Both ends are bound, so `followBindings` re-glues these placeholder endpoints to the ports. */
  const arrow: PlannedShape = {
    id: `${base}-arrow`,
    kind: "arrow",
    x1: box.x,
    y1: box.y,
    x2: target.bounds.x,
    y2: target.bounds.y,
    strokeStyle: "sketchy",
    routing: "straight",
    startBinding: { targetKind: "shape", targetId: (holder[0] ?? label).id, anchor: SIDE_PORT[OPPOSITE_SIDE[side]] },
    endBinding: { ...target.bind, anchor: SIDE_PORT[side] },
  };
  const plan: Plan = { shapes: [...target.parts, ...holder, label, arrow], frames: [], side };
  return plan;
});

const highlightError = (message: string, path: string) => new BadRequestError({ message, issues: [{ path, message }] });

/** A section highlight stands alone: one target, drawn as a box or ellipse, labeled with a callout instead of a title. */
const requireLoneSection = (req: Highlight): Effect.Effect<void, BadRequestError> => {
  if (req.targets.length > 1) return Effect.fail(highlightError("a section highlight takes one target", "targets"));
  if (req.shape === "frame") return Effect.fail(highlightError("a section highlight is a rect or ellipse", "shape"));
  if (req.title !== undefined) {
    return Effect.fail(highlightError("label a section highlight with a callout, not a title", "title"));
  }
  return Effect.void;
};

const planSectionHighlight = Effect.fn(function* (board: Scene, req: Highlight, section: Section, base: string) {
  yield* requireLoneSection(req);
  const card = yield* findCard(board, section);
  const kind = req.shape === "ellipse" ? "ellipse" : "rect";
  const plan: Plan = { shapes: [sectionShape(base, card, section, req.padding ?? DEFAULT_PADDING, kind)], frames: [] };
  return plan;
});

const requireObjects = (
  targets: ReadonlyArray<AnnotationTarget>,
): Effect.Effect<ReadonlyArray<ObjectRef>, BadRequestError> => {
  const refs = targets.flatMap((t) => (t.kind === "section" ? [] : [t]));
  return refs.length === targets.length
    ? Effect.succeed(refs)
    : Effect.fail(highlightError("a section highlight takes one target", "targets"));
};

/** A padded box, ellipse (with an optional title above it), or titled grouping frame around every target. */
const planObjectHighlight = Effect.fn(function* (board: Scene, req: Highlight, base: string) {
  const refs = yield* requireObjects(req.targets);
  const bounds = yield* Effect.forEach(refs, (ref) => objectBounds(board, ref));
  const box = grownBounds(unionBounds(bounds), req.padding ?? DEFAULT_PADDING);
  if (req.shape === "frame") {
    const plan: Plan = { shapes: [], frames: [{ id: base, name: req.title ?? "", ...box }] };
    return plan;
  }
  const title =
    req.title === undefined ? [] : [textShape(`${base}-label`, box.x, box.y - TITLE_GAP - LABEL_SIZE, req.title)];
  const plan: Plan = { shapes: [boxShape(base, req.shape ?? "rect", box), ...title], frames: [] };
  return plan;
});

const planHighlight = (board: Scene, req: Highlight, base: string) => {
  const [first] = req.targets;
  return first?.kind === "section"
    ? planSectionHighlight(board, req, first, base)
    : planObjectHighlight(board, req, base);
};

const takenIds = (board: Scene): ReadonlySet<string> =>
  new Set([...board.canvasShapes.map((s) => s.id), ...board.canvasFrames.map((f) => f.id)]);

const annotate = Effect.fn(function* (board: Scene, req: AnnotateRequest, caller: Caller) {
  const base = req.id ?? freshId("an-", takenIds(board));
  const plan = req.kind === "callout" ? yield* planCallout(board, req, base) : yield* planHighlight(board, req, base);
  const edit = yield* editCanvas(board, { upsertShapes: plan.shapes, upsertFrames: plan.frames }, caller);
  return { ...edit, base, plan };
});

/**
 * Lays out one callout or highlight from the board's current bounds and commits it as a `mutate_canvas` edit, so
 * agents name what they annotate instead of computing coordinates. Reusing `id` re-lays the same parts.
 */
export const annotateBoard = Effect.fn(function* (req: AnnotateRequest, caller: Caller) {
  yield* requireScope(caller, "edit");
  const {
    canvasShapes: ink,
    canvasFrames: frames,
    seq,
    base,
    plan,
  } = yield* commitCanvas((latest) => annotate(latest, req, caller), "canvas", caller);
  const out: AnnotationView = {
    ink,
    frames,
    seq,
    userFeedback: yield* drainUserFeedback(caller),
    annotation: {
      id: base,
      kind: req.kind,
      ...(plan.side === undefined ? {} : { side: plan.side }),
      shapeIds: plan.shapes.map((s) => s.id),
      frameIds: plan.frames.map((f) => f.id),
    },
  };
  return out;
});
