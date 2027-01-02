import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MAX_BODY_BYTES } from "../domain/limits.ts";
import { matchesTitle, readCapture, readEvidence } from "./hex-bundle.ts";

const title = "Design · Draugh";
const capture = {
  version: 1 as const,
  id: "demo",
  createdAtMs: 1,
  target: { mode: "window", windowTitle: title },
  events: [],
  transcript: { text: "Move it" },
  marks: [],
  keyframes: [],
  contactSheet: "contact-sheet.webp" as const,
};
it("holds changes of app or display focus and missing or ambiguous titles", () => {
  const matches = (entry: Parameters<typeof matchesTitle>[0]) => matchesTitle(entry, "Design");
  expect(matchesTitle({ ...capture, target: { mode: "window", windowTitle: "(1) Draft · Draugh" } }, "(1) Draft")).toBe(
    true,
  );
  const display = { ...capture, target: { mode: "display", windowTitle: title } };
  const front = { title, frontmost: true };
  const active = { windows: [{ title: "Private" }, front] };
  expect(matches({ ...capture, events: [{ kind: "click" }, { kind: "app_change", window_title: title }] })).toBe(true);
  expect(matches({ ...capture, events: [{ kind: "app_change", window_title: "Mail" }] })).toBe(false);
  expect(matches({ ...capture, target: { mode: "window" } })).toBe(false);
  expect(matches({ ...display, windows: [active] })).toBe(true);
  expect(matches({ ...display, windows: [] })).toBe(false);
  expect(matches({ ...display, windows: [active], target: { mode: "display", windowTitle: "Mail" } })).toBe(false);
  expect(matches({ ...display, windows: [active], events: [{ kind: "app_change", window_title: "Mail" }] })).toBe(
    false,
  );
  expect(matches({ ...display, windows: [active, { windows: [{ ...front, title: "Mail" }] }] })).toBe(false);
  expect(matches({ ...display, windows: [{ windows: [front, front] }] })).toBe(false);
  expect(matches({ ...display, windows: [{ windows: [] }] })).toBe(false);
  expect(matches({ ...display, target: { mode: "region", windowTitle: title }, windows: [active] })).toBe(false);
  expect(matches(display)).toBe(false);
});

it("matches speech by mark, falls back to frame file, and keeps unframed notes", async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "hex-test-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "note.hexannotation");
  mkdirSync(dir);
  writeFileSync(join(dir, "annotation.json"), JSON.stringify({ formatVersion: 1, annotation: capture }));
  const alias = join(root, "alias");
  symlinkSync(dir, alias);
  await expect(readCapture(alias)).rejects.toThrow("Invalid Hex package");
  const sheet = join(dir, capture.contactSheet);
  writeFileSync(sheet, "bad");
  await expect(readEvidence(dir, capture)).rejects.toThrow("Incomplete contact sheet");
  const data = Buffer.alloc(24);
  data.write("RIFF");
  data.writeUInt32LE(16, 4);
  data.write("WEBPVP8 ", 8);
  writeFileSync(sheet, data);
  expect(await readEvidence(dir, await readCapture(dir))).toMatchObject({
    contentType: "image/webp",
    notes: ["Move it"],
  });
  expect((await readEvidence(dir, { ...capture, transcript: { text: "" } })).notes).toEqual(["Hex annotation"]);
  const evidence = await readEvidence(dir, {
    ...capture,
    note: "Detail",
    marks: [
      { id: "a", description: "Arrow", frame: "b.png" },
      { id: "b", description: "Box", frame: "b.png" },
      { id: "c", description: "Pin" },
    ],
    keyframes: [
      { index: 2, file: "b.png" },
      { index: 1, file: "a.png", markId: "a", said: " Up " },
    ],
  });
  expect(evidence.notes).toEqual(["Up\nFrame 1 · Arrow", "Frame 2 · Box", "Pin"]);
  expect(evidence.transcript).toBe("Detail\nMove it");
});

it("rejects non-files and oversized sheets before reading", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "hex-size-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "annotation.json"));
  await expect(readCapture(dir)).rejects.toThrow("Invalid Hex file");
  const sheet = join(dir, capture.contactSheet);
  const data = Buffer.alloc(MAX_BODY_BYTES + 1);
  writeFileSync(sheet, data);
  await expect(readEvidence(dir, capture)).rejects.toThrow("Invalid Hex file");
  writeFileSync(sheet, data.subarray(1));
  await expect(readEvidence(dir, capture)).rejects.toThrow("Incomplete contact sheet");
});
