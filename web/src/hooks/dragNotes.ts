import type { DomJournal } from "../engine/gesture";
import { noteFollower, type DragCarry } from "../engine/noteFollowing";
import { leaderPath } from "../engine/noteLeader";
import { noteAnchor } from "../engine/notePlacement";
import { targetLookup } from "../engine/noteTargetBounds";
import { markRef } from "../engine/notes";
import type { Board, Mark } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { queryLeaderEl, queryNoteEl } from "./canvasElements";

export interface DragNoteBinding {
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
  readonly boundsAt: (dx: number, dy: number) => Bounds;
}

export function noteBindingsFor(
  world: HTMLElement | null,
  base: Board,
  carry: DragCarry,
): DragNoteBinding[] {
  const baseTargets = targetLookup(base);
  return base.marks.flatMap((mark) => {
    const ref = markRef(mark);
    const boundsAt =
      ref && mark.note && mark.status !== "resolved"
        ? noteFollower(base, baseTargets, ref, carry)
        : null;
    if (!boundsAt) return [];
    return [{ mark, el: queryNoteEl(world, mark.id), leaderEl: queryLeaderEl(world, mark.id), boundsAt }];
  });
}

export function moveNoteDom(
  journal: DomJournal,
  binding: { readonly el: HTMLElement | null; readonly leaderEl: SVGPathElement | null },
  note: NonNullable<Mark["note"]>,
  box: Bounds,
): void {
  const anchor = noteAnchor(box, note);
  if (binding.el) journal.style(binding.el, "transform", `translate3d(${anchor.x}px, ${anchor.y}px, 0)`);
  if (binding.leaderEl) journal.attr(binding.leaderEl, "d", leaderPath(box, note));
}

export function flushNoteDom(
  journal: DomJournal,
  notes: readonly DragNoteBinding[],
  dx: number,
  dy: number,
): void {
  for (const binding of notes) {
    if (!binding.mark.note) continue;
    moveNoteDom(journal, binding, binding.mark.note, binding.boundsAt(dx, dy));
  }
}
