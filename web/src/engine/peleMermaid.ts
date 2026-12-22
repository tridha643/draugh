import { render } from "pele";

const MERMAID_FONT = '"Instrument Sans", "Geist", system-ui, sans-serif';

export function renderMermaidSvg(source: string): string | null {
  const text = source.trim();
  if (!text) return null;
  try {
    return render(text, { fontFamily: MERMAID_FONT, idPrefix: "desk-preview-" }).svg;
  } catch {
    return null;
  }
}
