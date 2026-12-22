import { parsePropView } from "../cardProps";
import { MARK_TARGET_KINDS, type MarkTargetKind } from "../../../../src/domain/board-values";
import { cappedStyles, toRect } from "../elementCaps";
import { isObj, type Loose } from "../loose";
import { clampNoteSize, type NoteSize } from "../notePlacement";
import { isTone } from "../noteTone";
import { noteOffsetFromWire, noteSizeField } from "../noteWire";
import { optionalString, pickFrom, readNumber, readString } from "./wireFields";
import type { LineRange, Mark, MarkElement, MarkNoteData, MarkReply, MarkDisplayStatus, MarkTargetRef } from "../../types";

const DISPLAY_STATUSES: readonly MarkDisplayStatus[] = ["open", "seen", "working", "addressed", "resolved"];
const ACK_PRECEDENCE: readonly MarkDisplayStatus[] = ["seen", "working", "addressed"];

export function toLineRange(value: unknown): LineRange | undefined {
  if (!isObj(value)) return undefined;
  const { start, end } = value;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isInteger(start) ||
    !Number.isInteger(end)
  ) {
    return undefined;
  }
  return start >= 1 && end >= start ? { start, end } : undefined;
}

export function toMark(value: unknown): Mark | null {
  if (!isObj(value) || typeof value.id !== "string") return null;
  const target = isObj(value.target) ? value.target : {};
  const cardId = readString(value.cardId ?? target.cardId, "") || null;
  const targetRef = toTargetRef(target.ref ?? value.targetRef, cardId);
  return {
    id: value.id,
    label: readString(value.label, `#${value.id}`),
    cardId,
    status: displayedStatus(value),
    note: toNote(value, targetRef),
    targetRef: targetRef ?? undefined,
    ...markDetails(value, target),
    ...submittedAtField(value.submittedAt),
    ...agentAuthor(value),
  };
}

function markDetails(value: Loose, target: Loose): Pick<Mark, "replies" | "element" | "lineRange"> {
  const replies = toReplies(value);
  const element = toElement(target.element ?? value.element);
  const lineRange = toLineRange(value.lineRange);
  return {
    ...(replies.length > 0 ? { replies } : {}),
    ...(element ? { element } : {}),
    ...(lineRange ? { lineRange } : {}),
  };
}

function submittedAtField(submittedAt: unknown): Pick<Mark, "submittedAt"> {
  return typeof submittedAt === "string" || submittedAt === null ? { submittedAt } : {};
}

function noteOffset(value: Loose, note: Loose | null, targetRef: MarkTargetRef | null): { dx: number; dy: number } {
  return note && typeof note.dx === "number"
    ? { dx: readNumber(note.dx, 32), dy: readNumber(note.dy, 0) }
    : wireOffset(value, targetRef);
}

function wireOffset(value: Loose, targetRef: MarkTargetRef | null): { dx: number; dy: number } {
  const anchor = isObj(value.anchor) ? value.anchor : {};
  const target = isObj(value.target) ? value.target : {};
  const box = {
    x: readNumber(target.x, 0),
    y: readNumber(target.y, 0),
    w: readNumber(target.w, 0),
    h: readNumber(target.h, 0),
  };
  const anchorPoint = { x: readNumber(anchor.x, 0), y: readNumber(anchor.y, 0) };
  return noteOffsetFromWire(targetRef, anchorPoint, box);
}

function toNoteSize(value: Loose, note: Loose | null): NoteSize | null {
  const size = isObj(value.noteSize) ? value.noteSize : note;
  if (!size || typeof size.w !== "number" || typeof size.h !== "number") return null;
  return clampNoteSize({ w: size.w, h: size.h });
}

function toNote(value: Loose, targetRef: MarkTargetRef | null): MarkNoteData | undefined {
  const noteObj = isObj(value.note) ? value.note : null;
  const text = noteObj ? readString(noteObj.text, "") : optionalString(value.text);
  if (text === undefined) return undefined;
  const rawTone = noteObj?.tone ?? value.tone;
  const tone = isTone(rawTone) ? (rawTone as MarkNoteData["tone"]) : undefined;
  return {
    text,
    ...noteOffset(value, noteObj, targetRef),
    ...(tone ? { tone } : {}),
    ...noteSizeField(toNoteSize(value, noteObj)),
  };
}

function toElement(value: unknown): MarkElement | undefined {
  if (!isObj(value) || typeof value.selector !== "string" || !value.selector) return undefined;
  const styles = cappedStyles(value.styles);
  const view = parsePropView(value.view);
  return {
    selector: value.selector,
    tag: readString(value.tag, ""),
    textSnippet: readString(value.textSnippet, ""),
    outerHtmlSnippet: readString(value.outerHtmlSnippet, ""),
    ...(view ? { view } : {}),
    ...(styles ? { styles } : {}),
    ...(isObj(value.rect) ? { rect: toRect(value.rect) } : {}),
  };
}

function displayedStatus(value: Loose): MarkDisplayStatus {
  const status = pickFrom(value.status, DISPLAY_STATUSES, "open");
  if (status !== "open" || !isObj(value.seenBy)) return status;
  const acknowledgements = Object.values(value.seenBy);
  return ACK_PRECEDENCE.findLast((candidate) => acknowledgements.includes(candidate)) ?? "open";
}

function toTargetRef(raw: unknown, cardId: string | null): MarkTargetRef | null {
  if (
    isObj(raw) &&
    MARK_TARGET_KINDS.includes(raw.kind as MarkTargetKind) &&
    typeof raw.id === "string" &&
    raw.id
  ) {
    return { kind: raw.kind as MarkTargetKind, id: raw.id };
  }
  return cardId === null ? null : { kind: "card", id: cardId };
}

function toReply(value: unknown): MarkReply | undefined {
  if (!isObj(value) || typeof value.instance !== "string" || typeof value.body !== "string") {
    return undefined;
  }
  const body = value.body.trim();
  if (!value.instance || !body) return undefined;
  return {
    instance: value.instance,
    body,
    ...(typeof value.status === "string" ? { status: value.status } : {}),
    ...(typeof value.at === "string" ? { at: value.at } : {}),
  };
}

function toReplies(value: Loose): MarkReply[] {
  const thread = Array.isArray(value.replies) ? value.replies : [value.latestReply];
  return thread.flatMap((entry) => {
    const reply = toReply(entry);
    return reply ? [reply] : [];
  });
}

function agentAuthor(value: Loose): Pick<Mark, "authorKind" | "author"> {
  if (value.authorKind !== "agent") return {};
  const authorField = typeof value.author === "string" && value.author ? { author: value.author } : {};
  return { authorKind: "agent", ...authorField };
}
