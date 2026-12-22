import type { LineRange, Mark, MarkElement, MarkNoteData, MarkReply, MarkTargetRef } from "../../types";
import type { Bounds } from "../../../../src/domain/geo";
import { sameBox } from "../planeGeometry";
import { sameList } from "./valueEquality";

function sameBounds(left: Bounds | undefined, right: Bounds | undefined): boolean {
  if (left === right) return true;
  return left !== undefined && right !== undefined && sameBox(left, right);
}

export function sameNoteData(left: MarkNoteData | undefined, right: MarkNoteData | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.text === right.text &&
    left.dx === right.dx &&
    left.dy === right.dy &&
    left.tone === right.tone &&
    left.w === right.w &&
    left.h === right.h
  );
}

export function sameTargetRef(left: MarkTargetRef | undefined, right: MarkTargetRef | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.kind === right.kind && left.id === right.id;
}

function sameLineRange(left: LineRange | undefined, right: LineRange | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.start === right.start && left.end === right.end;
}

function sameRecord(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index++) {
    const key = leftKeys[index]!;
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function sameElement(left: MarkElement | undefined, right: MarkElement | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.selector === right.selector &&
    left.tag === right.tag &&
    left.textSnippet === right.textSnippet &&
    left.outerHtmlSnippet === right.outerHtmlSnippet &&
    sameBounds(left.rect, right.rect) &&
    sameRecord(left.styles, right.styles)
  );
}

const sameReply = (left: MarkReply, right: MarkReply): boolean =>
  left.instance === right.instance && left.body === right.body && left.status === right.status && left.at === right.at;

function sameMarkState(left: Mark, right: Mark): boolean {
  return (
    left.label === right.label &&
    left.status === right.status &&
    left.submittedAt === right.submittedAt &&
    left.authorKind === right.authorKind &&
    left.author === right.author &&
    sameList(left.replies, right.replies, sameReply)
  );
}

export function sameMark(left: Mark, right: Mark): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.clientKey === right.clientKey &&
      left.cardId === right.cardId &&
      sameMarkState(left, right) &&
      sameTargetRef(left.targetRef, right.targetRef) &&
      sameNoteData(left.note, right.note) &&
      sameLineRange(left.lineRange, right.lineRange) &&
      sameElement(left.element, right.element))
  );
}
