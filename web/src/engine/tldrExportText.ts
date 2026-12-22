import type { RichTextRun, TextStyle } from "../types";
import type { Loose } from "./loose";

export function documentText(text: string, runs?: readonly RichTextRun[]) {
  const content: { type: string; content: Loose[] }[] = [{ type: "paragraph", content: [] }];
  for (const run of runs?.length ? runs : [{ text }]) {
    const marks = Object.entries(run)
      .filter(([, v]) => v === true)
      .map(([type]) => ({ type }));
    run.text.split("\n").forEach((part, i) => {
      if (i) content.push({ type: "paragraph", content: [] });
      if (part) content.at(-1)!.content.push({ type: "text", text: part, marks });
    });
  }
  return { type: "doc", content };
}

export const fontName = (font: TextStyle["fontFamily"]) =>
  font === "excalidraw" || font === "tldraw" || !font ? "draw" : font;
