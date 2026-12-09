const X_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}\/(?:status|article)|i\/(?:web\/status|article))\/(\d{5,25})/;

/** Returns a normalized x.com URL when the pasted text is an X post or article link. */
export function parseXUrl(text: string): string | null {
  const match = X_URL.exec(text.trim());
  return match ? match[0].replace(/^http:/, "https:").replace(/twitter\.com|mobile\.x\.com|www\.x\.com/, "x.com") : null;
}

/** `x.com/<handle>/status/<id>` → `{ handle, id }` for the optimistic paste card. */
export function xUrlParts(url: string): { readonly handle: string; readonly id: string } | null {
  const m = /x\.com\/([A-Za-z0-9_]{1,15})\/(?:status|article)\/(\d+)/.exec(url) ?? /x\.com\/i\/(?:web\/status|article)\/(\d+)/.exec(url);
  if (!m) return null;
  return m.length === 3 ? { handle: m[1] ?? "x", id: m[2] ?? "" } : { handle: "x", id: m[1] ?? "" };
}
