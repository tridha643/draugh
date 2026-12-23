const X_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:([A-Za-z0-9_]{1,15})\/(?:status|article)|i\/(?:web\/status|article))\/\d{5,25}/;

export function parseXUrl(text: string): string | null {
  const match = X_URL.exec(text.trim());
  return match ? match[0].replace(/^http:/, "https:").replace(/twitter\.com|mobile\.x\.com|www\.x\.com/, "x.com") : null;
}

export const xUrlHandle = (url: string): string => X_URL.exec(url)?.[1] ?? "x";
