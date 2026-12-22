import { render } from "pele";

const MARKDOWN_CARD_FONT = '"Instrument Sans", "Geist", system-ui, sans-serif';

export function renderMermaidSvg(source: string): string | null {
  const text = source.trim();
  if (!text) return null;
  try {
    return render(text, { fontFamily: MARKDOWN_CARD_FONT, idPrefix: "desk-preview-" }).svg;
  } catch {
    return null;
  }
}
