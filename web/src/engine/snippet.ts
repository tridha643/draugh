const SNIPPET_TAGS = /<(?:style|div|svg|table|section|main|!doctype)\b/i;

export function looksLikeHtmlSnippet(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 3) return false;
  return (trimmed.startsWith("<") && /<\/?[a-z!][^>]*>/i.test(trimmed)) || SNIPPET_TAGS.test(trimmed);
}

export function snippetTitle(html: string): string {
  const extract = (pattern: RegExp): string =>
    (pattern.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const title = extract(/<title[^>]*>([\s\S]*?)<\/title>/i) || extract(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  return (title || "Snippet").slice(0, 80);
}

export function snippetId(rand: () => number = Math.random): string {
  return `snippet-${Array.from({ length: 8 }, () => Math.floor(rand() * 36).toString(36)).join("")}`;
}
