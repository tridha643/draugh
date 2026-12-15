import { growLabel } from "../../../src/domain/text-fonts";
import type { AgentPrimitive, CanvasFrame, InkShape } from "../types";

const MIN_TEXT_PX = 12;
const MAX_TEXT_PX = 72;
const DEFAULT_TEXT_PX = 20;

/** Stable rough.js seed per primitive id, so agent sketches never re-jitter between renders. */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 2 ** 31;
}

const textSize = (h: number): number => (h > 0 ? Math.min(MAX_TEXT_PX, Math.max(MIN_TEXT_PX, h)) : DEFAULT_TEXT_PX);

/** Agent shape → the same ink shape the human's tools draw, tagged `agent-` and painted in its own color. */
export function primitiveToInk(p: AgentPrimitive): InkShape | null {
  const { id, kind, x, y, w, h, text, ...style } = p;
  const base = { id: `agent-${id}`, seed: seedOf(id), ...style };
  if (kind === "frame") return null;
  if (kind === "text") {
    const size = textSize(h);
    return { ...base, kind, x, y: y + size, text: text ?? "", size };
  }
  const shape = { ...base, kind, ...(text ? { label: text } : {}), x1: x, y1: y, x2: x + w, y2: y + h };
  return kind === "line" || kind === "arrow" ? shape : growLabel(shape);
}

/** Agent frames as read-only canvas frames (normalized so a negative w/h still draws). */
export function primitiveFrames(primitives: readonly AgentPrimitive[]): CanvasFrame[] {
  return primitives
    .filter((p) => p.kind === "frame")
    .map((p) => ({
      id: `agent-${p.id}`,
      name: p.text ?? "",
      x: Math.min(p.x, p.x + p.w),
      y: Math.min(p.y, p.y + p.h),
      w: Math.abs(p.w),
      h: Math.abs(p.h),
    }));
}
