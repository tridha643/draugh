import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { completeSheet, withoutUnread } from "../domain/hex.ts";
import { MAX_BODY_BYTES } from "../domain/limits.ts";

const optionalText = Schema.optionalKey(Schema.String);
const manifest = Schema.Struct({
  formatVersion: Schema.Literal(1),
  annotation: Schema.Struct({
    version: Schema.Literal(1),
    id: Schema.String.check(Schema.isBetweenLength(1, 128)),
    createdAtMs: Schema.Int,
    target: Schema.Struct({ mode: Schema.String, windowTitle: optionalText }),
    windows: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          windows: Schema.Array(Schema.Struct({ frontmost: Schema.optionalKey(Schema.Boolean), title: optionalText })),
        }),
      ),
    ),
    events: Schema.Array(Schema.Struct({ kind: Schema.String, window_title: optionalText })),
    transcript: Schema.Struct({
      text: Schema.String,
      missing: Schema.optionalKey(Schema.Struct({ retry: Schema.optionalKey(Schema.Boolean) })),
    }),
    note: optionalText,
    marks: Schema.Array(Schema.Struct({ id: Schema.String, frame: optionalText, description: Schema.String })),
    keyframes: Schema.Array(
      Schema.Struct({ index: Schema.Int, file: Schema.String, markId: optionalText, said: optionalText }),
    ),
    contactSheet: Schema.Literals(["contact-sheet.png", "contact-sheet.webp"]),
  }),
});
type Capture = typeof manifest.Type.annotation;

const readFile = async (path: string, limit: number) => {
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > limit) throw new Error("Invalid Hex file");
  return file.readFile();
};

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(manifest));

export const readCapture = async (dir: string) => {
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid Hex package");
  const data = await readFile(join(dir, "annotation.json"), 64 * 1024 * 1024);
  return decode(data.toString("utf8")).annotation;
};

const frontTitles = ({ target, windows, events }: Capture) => {
  const titles = [target.windowTitle, ...events.filter((e) => e.kind === "app_change").map((e) => e.window_title)];
  if (target.mode === "window") return titles;
  if (target.mode !== "display" || !windows?.length) return [];
  // why: Hex can name the window under the ink even when another window has focus.
  for (const snapshot of windows) {
    const [front, other] = snapshot.windows.filter((w) => w.frontmost);
    titles.push(other ? undefined : front?.title);
  }
  return titles;
};

export const matchesTitle = (capture: Capture, name: string) => {
  const titles = frontTitles(capture);
  const expected = name + " · Draugh";
  if (!titles.length) return false;
  return titles.every((title) => title !== undefined && (title === expected || withoutUnread(title) === expected));
};

export const readEvidence = async (dir: string, capture: Capture) => {
  const { id, contactSheet, keyframes, marks } = capture;
  const transcript = [capture.note, capture.transcript.text].filter(Boolean).join("\n").trim();
  const notes = marks.map((mark) => {
    const frame = keyframes.find((f) => f.markId === mark.id) ?? keyframes.find((f) => f.file === mark.frame);
    const speech = frame?.said?.trim() || (marks.length === 1 ? transcript : "");
    const label = frame ? `Frame ${frame.index} · ${mark.description}` : mark.description;
    return [speech, label].filter(Boolean).join("\n");
  });
  if (!notes.length) notes.push(transcript || "Hex annotation");
  const contentType = contactSheet.endsWith(".png") ? "image/png" : "image/webp";
  const data = await readFile(join(dir, contactSheet), MAX_BODY_BYTES);
  if (!completeSheet(data, contentType)) throw new Error("Incomplete contact sheet");
  return { id, notes, transcript, contentType, dataBase64: data.toString("base64") };
};
