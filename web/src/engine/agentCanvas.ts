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
  const base = { id: `agent-${p.id}`, seed: seedOf(p.id), color: p.color };
  if (p.kind === "frame") return null;
  if (p.kind === "text") {
    const size = textSize(p.h);
    return { ...base, kind: "text", x: p.x, y: p.y + size, text: p.text ?? "", size, ...(p.fontFamily ? { fontFamily: p.fontFamily } : {}) };
  }
  return {
    ...base,
    kind: p.kind,
    x1: p.x,
    y1: p.y,
    x2: p.x + p.w,
    y2: p.y + p.h,
    ...(p.fillStyle ? { fillStyle: p.fillStyle } : {}),
    ...(p.routing ? { routing: p.routing } : {}),
  };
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
