import { render } from "pele";

/** Same sans stack the `/s/:id` Markdown cards use, so a preview measures like the card it becomes. */
const MERMAID_FONT = '"Instrument Sans", "Geist", system-ui, sans-serif';

/**
 * Any Mermaid diagram Pele supports as themeable SVG (colors come from `--pele-*` CSS variables, so a palette
 * switch restyles it without a re-render), or `null` for empty or invalid source. Pele escapes diagram text and
 * filters links, so the SVG is safe to inject.
 */
export function renderMermaidSvg(source: string): string | null {
  const text = source.trim();
  if (!text) return null;
  try {
    return render(text, { fontFamily: MERMAID_FONT, idPrefix: "desk-preview-" }).svg;
  } catch {
    return null;
  }
}

/** A `kind: "md"` card body whose single ```` ```mermaid ```` fence the sandbox renders with Pele. */
export const mermaidCardMarkdown = (source: string): string => `\`\`\`mermaid\n${source.trim()}\n\`\`\`\n`;
