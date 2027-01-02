import { Schema } from "effect";
import { MAX_MARK_TEXT } from "./limits.ts";

const text = Schema.String.check(Schema.isBetweenLength(1, MAX_MARK_TEXT));

export const HexRequest = Schema.Struct({
  id: Schema.String.check(Schema.isBetweenLength(1, 128)),
  boardName: Schema.String,
  generation: Schema.NullOr(Schema.String),
  notes: Schema.Array(text).check(Schema.isBetweenLength(1, 200)),
  transcript: Schema.String.check(Schema.isMaxLength(MAX_MARK_TEXT)),
  contentType: Schema.Literals(["image/png", "image/webp"]),
  dataBase64: Schema.String,
});
export type HexRequest = typeof HexRequest.Type;

export interface HexEvidence {
  readonly url: string;
  readonly notes: readonly string[];
}

export const completeSheet = (bytes: Uint8Array, mime: string): boolean => {
  const data = Buffer.from(bytes);
  if (mime === "image/png")
    return (
      data.length >= 45 &&
      data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
      data.subarray(-12).toString("hex") === "0000000049454e44ae426082"
    );
  return (
    data.length >= 20 &&
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 15) === "WEBPVP8" &&
    data.readUInt32LE(4) + 8 === data.length
  );
};

// why: Draugh's unread prefix can look exactly like the start of another Board's name.
export const withoutUnread = (name: string) => name.replace(/^\(\d+\) /u, "");

export const uniqueHexBoard = <T extends { readonly name: string; readonly id: string; readonly settled: boolean }>(
  boards: readonly T[],
  id: string,
) => {
  const match = boards.find((b) => b.id === id);
  if (!match || match.settled) return null;
  const names = new Set([match.name, withoutUnread(match.name)]);
  return boards.some((b) => b.id !== id && (names.has(b.name) || names.has(withoutUnread(b.name)))) ? null : match;
};
