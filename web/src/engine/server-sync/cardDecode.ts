import { CARD_KINDS, HEIGHT_MODES } from "../../../../src/domain/board-values";
import { isSafeMediaUrl } from "../safeLinks";
import { isObj, type Loose } from "../loose";
import { optionalString, pickFrom, readNumber, readString } from "./wireFields";
import { toXPost } from "./xPostDecode";
import type { Card, Frame, ImageContent } from "../../types";

export function toImage(value: unknown): ImageContent | undefined {
  if (!isObj(value) || typeof value.url !== "string" || !isSafeMediaUrl(value.url)) return undefined;
  const naturalWidth = readNumber(value.naturalWidth, 0);
  const naturalHeight = readNumber(value.naturalHeight, 0);
  const caption = readString(value.caption, "").trim();
  return {
    url: value.url,
    alt: readString(value.alt, ""),
    ...(naturalWidth > 0 && naturalHeight > 0 ? { naturalWidth, naturalHeight } : {}),
    ...(caption ? { caption } : {}),
  };
}

const blankCard = (id: string): Card => ({
  id,
  kind: "html",
  title: id,
  rev: 1,
  frame: { x: 0, y: 0, w: 480, h: 320 },
  order: 0,
});

export function toCard(value: unknown, previous?: Card): Card | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  const known = previous ?? blankCard(value.id);
  return {
    id: value.id,
    kind: pickFrom(value.kind, CARD_KINDS, known.kind),
    title: readString(value.title ?? value.name, known.title),
    rev: readNumber(value.rev, known.rev),
    frame: toFrame(isObj(value.frame) ? value.frame : value, known.frame),
    order: known.order,
    component: optionalString(value.component),
    ...cardMedia(value, known),
  };
}

function cardMedia(value: Loose, known: Card): Pick<Card, "url" | "pngUrl" | "x" | "image"> {
  return {
    url: optionalString(value.url) ?? known.url,
    pngUrl: optionalString(value.pngUrl) ?? known.pngUrl,
    x: toXPost(value.x ?? value.post) ?? known.x,
    image: toImage(value.image) ?? known.image,
  };
}

function toFrame(rawFrame: Loose, fallback: Frame): Frame {
  const frame = {
    x: readNumber(rawFrame.x, fallback.x),
    y: readNumber(rawFrame.y, fallback.y),
    w: readNumber(rawFrame.w, fallback.w),
    h: readNumber(rawFrame.h, fallback.h),
  };
  const heightMode =
    HEIGHT_MODES.find((mode) => mode === rawFrame.heightMode) ?? fallback.heightMode;
  return heightMode ? { ...frame, heightMode } : frame;
}
