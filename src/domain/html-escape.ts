const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES.get(ch) ?? ch);

const HTML_UNESCAPES: ReadonlyMap<string, string> = new Map([...HTML_ESCAPES].map(([ch, entity]) => [entity, ch]));

export const unescapeHtml = (text: string): string =>
  text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => HTML_UNESCAPES.get(entity) ?? entity);
