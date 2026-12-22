import { boundFollowers, followLinesShifted } from "../engine/followBindings";
import type { DomJournal } from "../engine/gesture";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { isLineInk, snapLineEnds, type LineInk } from "../engine/lineBindings";
import { markRef } from "../engine/notes";
import { createSnapTargetIndex, SNAP_RADIUS_PX, type SnapHit, type SnapTargetIndex } from "../engine/snap";
import { snapTargets } from "../engine/snapTargets";
import { translateShape } from "../engine/translateSelection";
import type { ActiveInkOverlayHandle } from "../primitives/InkLayer";
import type { Board, InkShape, Mark } from "../types";
import { inkElementsOf } from "./canvasElements";
import { moveNoteDom } from "./dragNotes";

export interface PinnedShapeNote {
  readonly shapeId: string;
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
}

export interface FollowPlan {
  readonly targetIndex: SnapTargetIndex;
  readonly carried: ReadonlySet<string>;
  readonly followers: readonly LineInk[];
  readonly loneLine: LineInk | null;
  readonly hiddenEls: readonly SVGElement[];
  readonly pinnedNotes: readonly PinnedShapeNote[];
}

function pinnedShapeNotes(
  world: HTMLElement | null,
  marks: readonly Mark[],
  shapeIds: ReadonlySet<string>,
): PinnedShapeNote[] {
  const pinned: PinnedShapeNote[] = [];
  for (const mark of marks) {
    if (!mark.note || mark.status === "resolved") continue;
    const ref = markRef(mark);
    if (!ref || ref.kind !== "shape" || !shapeIds.has(ref.id)) continue;
    pinned.push({
      shapeId: ref.id,
      mark,
      el: world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(mark.id)}"]`) ?? null,
      leaderEl: world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(mark.id)}"]`) ?? null,
    });
  }
  return pinned;
}

export function planFollow(
  world: HTMLElement | null,
  base: Board,
  carried: ReadonlySet<string>,
  skip: ReadonlySet<string>,
  loneLineId: string | null,
): FollowPlan | null {
  const followerIds = new Set(boundFollowers(base.ink, carried, skip));
  const loneLine =
    base.ink.find((shape): shape is LineInk => shape.id === loneLineId && isLineInk(shape)) ?? null;
  if (loneLine === null && followerIds.size === 0) return null;

  const followers = base.ink.filter(
    (shape): shape is LineInk => followerIds.has(shape.id) && isLineInk(shape),
  );
  const hiddenIds = new Set(followerIds);
  if (loneLine) hiddenIds.add(loneLine.id);

  return {
    targetIndex: createSnapTargetIndex(snapTargets(base)),
    carried,
    followers,
    loneLine,
    hiddenEls: inkElementsOf(world, hiddenIds),
    pinnedNotes: pinnedShapeNotes(world, base.marks, hiddenIds),
  };
}
function previewPinnedNotes(
  journal: DomJournal,
  pinnedNotes: readonly PinnedShapeNote[],
  preview: readonly InkShape[],
): void {
  if (pinnedNotes.length === 0) return;
  const previewById = new Map(preview.map((shape) => [shape.id, shape]));
  for (const note of pinnedNotes) {
    if (!note.mark.note) continue;
    const shape = previewById.get(note.shapeId);
    if (shape) moveNoteDom(journal, note, note.mark.note, inkShapeBounds(shape));
  }
}

export function previewFollow(
  journal: DomJournal,
  plan: FollowPlan,
  dx: number,
  dy: number,
  zoom: number,
  activeInk: ActiveInkOverlayHandle | null,
  showSnap: (hits: readonly SnapHit[]) => void,
): void {
  for (let index = 0; index < plan.hiddenEls.length; index++) {
    journal.style(plan.hiddenEls[index]!, "display", "none");
  }
  const preview: InkShape[] =
    plan.followers.length > 0
      ? followLinesShifted(plan.followers, plan.targetIndex.byKey, plan.carried, dx, dy)
      : [];
  if (plan.loneLine) {
    const snapped = snapLineEnds(
      translateShape(plan.loneLine, dx, dy),
      plan.targetIndex,
      SNAP_RADIUS_PX / zoom,
      plan.carried,
    );
    preview.push(snapped.line);
    showSnap(snapped.hits);
  }
  activeInk?.setPreviewShapes(preview);
  previewPinnedNotes(journal, plan.pinnedNotes, preview);
}
