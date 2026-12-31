import { markdownEditors } from "../primitives/markdownDrop";
import type { GestureRuntime } from "./gestureRuntime";
import type { GestureOf } from "./gestureTypes";

function draggedItem(run: GestureRuntime, move: GestureOf["move"]) {
  if (!move.moved || run.state.readonly || move.ids.size + move.inkIds.size !== 1) return;
  if (move.ids.size) return run.board.cards.find((card) => move.ids.has(card.id) && !card.srcdoc);
  const ink = run.board.ink.find((shape) => move.inkIds.has(shape.id));
  return ink?.kind === "text" ? ink.text : undefined;
}

export function markdownDropTarget(run: GestureRuntime, move: GestureOf["move"], event: React.PointerEvent, preview = false) {
  if (!markdownEditors.size) return;
  const item = event.altKey ? undefined : draggedItem(run, move);
  for (const [list, drop] of markdownEditors) {
    if (!run.worldRef.current?.contains(list) || move.ids.has(list.dataset.editorId!)) continue;
    if (drop(event, item, preview ? run.journal : undefined)) return list.dataset.editorId;
  }
}
