const insertAfter = (html: string, pattern: RegExp, insert: string): string | null => {
  const match = pattern.exec(html);
  if (match === null) return null;
  const at = match.index + match[0].length;
  return `${html.slice(0, at)}${insert}${html.slice(at)}`;
};

const HEAD_OPEN_RE = /<head\b[^>]*>/i;
export const HTML_OPEN_RE = /<html\b[^>]*>/i;
const BODY_OPEN_RE = /<body\b[^>]*>/i;

export const injectIntoDocument = (html: string, head: string, body: string): string => {
  const withHead = insertAfter(html, HEAD_OPEN_RE, head) ?? insertAfter(html, HTML_OPEN_RE, `<head>${head}</head>`);
  const doc = withHead ?? `${head}${html}`;
  return insertAfter(doc, BODY_OPEN_RE, body) ?? `${doc}${body}`;
};
