const SNIPPET_TAGS = /<(?:style|div|svg|table|section|main|!doctype)\b/i;

/** True when pasted `text/plain` reads as an HTML or SVG snippet. */
export function looksLikeHtmlSnippet(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 3) return false;
  return (trimmed.startsWith("<") && /<\/?[a-z!][^>]*>/i.test(trimmed)) || SNIPPET_TAGS.test(trimmed);
}

/** Card title for a pasted snippet: its `<title>`, then its first heading, then "Snippet". */
export function snippetTitle(html: string): string {
  const extract = (pattern: RegExp): string =>
    (pattern.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const title = extract(/<title[^>]*>([\s\S]*?)<\/title>/i) || extract(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  return (title || "Snippet").slice(0, 80);
}

/** `snippet-<8 base36 chars>`, valid as a Desk card id. */
export function snippetId(rand: () => number = Math.random): string {
  return `snippet-${Array.from({ length: 8 }, () => Math.floor(rand() * 36).toString(36)).join("")}`;
}
