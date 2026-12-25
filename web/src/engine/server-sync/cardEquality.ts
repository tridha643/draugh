import type { Card, Edge, Frame, ImageContent } from "../../types";
import { sameBox } from "../planeGeometry";
import { sameOptionalPoint } from "./valueEquality";

export function sameFrame(left: Frame, right: Frame): boolean {
  return left === right || (sameBox(left, right) && left.heightMode === right.heightMode);
}

export function sameImage(left: ImageContent | undefined, right: ImageContent | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.url === right.url &&
    left.alt === right.alt &&
    left.naturalWidth === right.naturalWidth &&
    left.naturalHeight === right.naturalHeight &&
    left.caption === right.caption
  );
}

export function sameCardMeta(left: Card, right: Card): boolean {
  return (
    left.kind === right.kind &&
    left.title === right.title &&
    left.rev === right.rev &&
    left.baseVersion === right.baseVersion &&
    left.url === right.url &&
    left.pngUrl === right.pngUrl &&
    left.srcdoc === right.srcdoc &&
    sameImage(left.image, right.image)
  );
}

export function sameCard(left: Card, right: Card): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.order === right.order &&
      sameFrame(left.frame, right.frame) &&
      sameCardMeta(left, right))
  );
}

export function sameEdge(left: Edge, right: Edge): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.from === right.from &&
      left.to === right.to &&
      left.style === right.style &&
      left.routing === right.routing &&
      left.color === right.color &&
      sameOptionalPoint(left.bend, right.bend))
  );
}
