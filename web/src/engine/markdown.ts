/**
 * Tiny X Article Markdown reader: the subset `renderArticleMarkdown` emits (headings, quotes, lists, code
 * fences, images, links, emphasis). Output is plain data so React renders it as text — never raw HTML.
 */

export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong" | "em" | "code"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

export type Block =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly inline: readonly Inline[] }
  | { readonly kind: "paragraph" | "quote"; readonly inline: readonly Inline[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "image"; readonly src: string; readonly alt: string }
  | { readonly kind: "rule" };

const INLINE_RE = /\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
const SAFE_HREF = /^https?:\/\//i;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const at = m.index;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    const [, strong, em, em2, code, label, href] = m;
    const emphasis = em ?? em2;
    if (strong !== undefined) out.push({ kind: "strong", text: strong });
    else if (emphasis !== undefined) out.push({ kind: "em", text: emphasis });
    else if (code !== undefined) out.push({ kind: "code", text: code });
    else if (label !== undefined && href !== undefined && SAFE_HREF.test(href)) out.push({ kind: "link", text: label, href });
    else out.push({ kind: "text", text: label ?? m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const IMAGE_RE = /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/;
const UL_RE = /^[-*]\s+(.*)$/;
const OL_RE = /^\d+[.)]\s+(.*)$/;

function lineBlock(line: string): Block | { readonly kind: "item"; readonly ordered: boolean; readonly inline: Inline[] } {
  const heading = HEADING_RE.exec(line);
  if (heading) return { kind: "heading", level: heading[1]!.length as 1 | 2 | 3, inline: parseInline(heading[2] ?? "") };
  const image = IMAGE_RE.exec(line);
  if (image) return { kind: "image", alt: image[1] ?? "", src: image[2] ?? "" };
  if (/^(?:---|\*\*\*|___)$/.test(line)) return { kind: "rule" };
  if (line.startsWith(">")) return { kind: "quote", inline: parseInline(line.replace(/^>\s?/, "")) };
  const ul = UL_RE.exec(line);
  if (ul) return { kind: "item", ordered: false, inline: parseInline(ul[1] ?? "") };
  const ol = OL_RE.exec(line);
  if (ol) return { kind: "item", ordered: true, inline: parseInline(ol[1] ?? "") };
  return { kind: "paragraph", inline: parseInline(line) };
}

export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    if (line.startsWith("```")) {
      const body: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? "").trim().startsWith("```"); i++) body.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const block = lineBlock(line);
    if (block.kind !== "item") {
      blocks.push(block);
      continue;
    }
    const prev = blocks.at(-1);
    if (prev?.kind === "list" && prev.ordered === block.ordered) blocks[blocks.length - 1] = { ...prev, items: [...prev.items, block.inline] };
    else blocks.push({ kind: "list", ordered: block.ordered, items: [block.inline] });
  }
  return blocks;
}
