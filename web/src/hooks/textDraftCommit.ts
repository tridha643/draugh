import { clampTextSize } from "../engine/resizeBounds";
import { editRuns } from "../engine/richText";
import { isItemLocked } from "../engine/structure";
import { commitFinishedShape } from "./gestureDraw";
import type { GestureContext } from "./gestureTypes";
import { newId, newSeed } from "./newIds";
import { TEXT_PX, type TextDraft } from "./textDraft";

function commitTextEdit(ctx: GestureContext, editId: string, text: string): void {
  const present = ctx.state.present();
  const current = present.ink.find((shape) => shape.id === editId);
  if (!current || current.kind !== "text" || isItemLocked(present.frames, current) || current.text === text) return;
  const ink = text.trim()
    ? present.ink.map((shape) => (shape.id === editId ? { ...current, text, richText: editRuns(current.richText, text) } : shape))
    : present.ink.filter((shape) => shape.id !== editId);
  if (!text.trim()) ctx.selection.setInkSelection(new Set());
  ctx.state.commitBoard({ ...present, ink });
}

export function commitTextDraft(
  ctx: GestureContext,
  draft: TextDraft | null,
  raw: string | null,
): void {
  if (!draft || raw === null) return;
  const text = raw.trimEnd();
  if (draft.editId) {
    commitTextEdit(ctx, draft.editId, text);
    return;
  }
  if (!text.trim()) return;
  const size = clampTextSize(TEXT_PX / ctx.camera.z);
  commitFinishedShape(ctx, {
    id: newId("ink"),
    seed: newSeed(),
    kind: "text",
    x: draft.x,
    y: draft.y + size,
    text,
    size,
  });
}
