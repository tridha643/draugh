import { boundsIntersect } from "../engine/planeGeometry";
import type { Card, Frame } from "../types";
import type { Point } from "../../../src/domain/geo";

export const SNIPPET_W_PX = 520;
export const SNIPPET_H_PX = 360;
export const SNIPPET_GAP_PX = 40;
export const SERVER_X_CARD_SLOT = { w: 440, h: 300, gap: 32 } as const;
export const EMBED_PX = { w: 640, h: 400 } as const;
export function findFreeCardFrame(
  cards: readonly Card[],
  center: Point,
  width: number,
  height: number,
  gap: number,
  heightMode: Frame["heightMode"] = "auto",
): Frame {
  let frame: Frame = { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height, heightMode };
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!cards.some((other) => boundsIntersect(other.frame, frame))) break;
    frame = { ...frame, x: frame.x + width + gap };
  }
  return frame;
}
