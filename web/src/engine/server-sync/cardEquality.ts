import type { Card, Edge, Frame, ImageContent, XAuthor, XMedia, XPost } from "../../types";
import { sameBox } from "../planeGeometry";
import { sameList, sameValue, sameOptionalPoint } from "./valueEquality";

export function sameFrame(left: Frame, right: Frame): boolean {
  return left === right || (sameBox(left, right) && left.heightMode === right.heightMode);
}

const sameXMedia = (left: XMedia, right: XMedia): boolean =>
  left.type === right.type && left.url === right.url && left.poster === right.poster;

function sameXAuthor(left: XAuthor, right: XAuthor): boolean {
  return left.name === right.name && left.handle === right.handle && left.avatarUrl === right.avatarUrl;
}

function sameXQuote(left: XPost["quote"], right: XPost["quote"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.text === right.text && sameXAuthor(left.author, right.author);
}

function sameXArticle(left: XPost["article"], right: XPost["article"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.title === right.title && left.excerpt === right.excerpt && left.markdown === right.markdown;
}

function sameXSnapshot(left: XPost["snapshot"], right: XPost["snapshot"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.url === right.url && left.width === right.width && left.height === right.height;
}

function sameXText(left: XPost, right: XPost): boolean {
  return (
    left.url === right.url &&
    left.text === right.text &&
    left.createdAt === right.createdAt &&
    left.pending === right.pending
  );
}

export function sameXPost(left: XPost | undefined, right: XPost | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    sameXText(left, right) &&
    sameXAuthor(left.author, right.author) &&
    sameXQuote(left.quote, right.quote) &&
    sameXArticle(left.article, right.article) &&
    sameXSnapshot(left.snapshot, right.snapshot) &&
    sameList(left.mediaUrls, right.mediaUrls, sameValue) &&
    sameList(left.media, right.media, sameXMedia)
  );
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
    left.transient === right.transient &&
    left.kind === right.kind &&
    left.title === right.title &&
    left.rev === right.rev &&
    left.url === right.url &&
    left.pngUrl === right.pngUrl &&
    left.srcdoc === right.srcdoc &&
    sameXPost(left.x, right.x) &&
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
