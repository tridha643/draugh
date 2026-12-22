import type { RigShape } from "./rigShapes";

export type ReorderDirection = "forward" | "backward" | "front" | "back";

function stepForward<S extends RigShape>(shapes: readonly S[], selectedInkIds: ReadonlySet<string>): readonly S[] {
  const reordered = shapes.slice();
  for (let index = reordered.length - 2; index >= 0; index--) {
    const current = reordered[index]!;
    const next = reordered[index + 1]!;
    if (selectedInkIds.has(current.id) && !selectedInkIds.has(next.id)) {
      reordered[index] = next;
      reordered[index + 1] = current;
    }
  }
  return reordered;
}

function stepBackward<S extends RigShape>(shapes: readonly S[], selectedInkIds: ReadonlySet<string>): readonly S[] {
  const reordered = shapes.slice();
  for (let index = 1; index < reordered.length; index++) {
    const previous = reordered[index - 1]!;
    const current = reordered[index]!;
    if (selectedInkIds.has(current.id) && !selectedInkIds.has(previous.id)) {
      reordered[index - 1] = current;
      reordered[index] = previous;
    }
  }
  return reordered;
}

export function reorderInkShapes<S extends RigShape>(
  shapes: readonly S[],
  selectedInkIds: ReadonlySet<string>,
  direction: ReorderDirection,
): readonly S[] {
  if (selectedInkIds.size === 0) return shapes;
  if (direction === "forward") return stepForward(shapes, selectedInkIds);
  if (direction === "backward") return stepBackward(shapes, selectedInkIds);
  const picked = shapes.filter((shape) => selectedInkIds.has(shape.id));
  const unselected = shapes.filter((shape) => !selectedInkIds.has(shape.id));
  return direction === "front" ? [...unselected, ...picked] : [...picked, ...unselected];
}
