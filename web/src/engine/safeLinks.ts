export const openLinkConfirmText = (href: string): string => `Open external link in a new tab?\n\n${href}`;

export const SAFE_ASSET_PATH_RE = /^\/a\/[a-z0-9][a-z0-9_.-]{0,136}$/i;

export function externalHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export const isSafeHref = (href: string): boolean => externalHref(href) !== null;

export const isSafeMediaUrl = (url: string): boolean => SAFE_ASSET_PATH_RE.test(url) || isSafeHref(url);

export function openExternalLink(href: string): void {
  if (window.confirm(openLinkConfirmText(href))) window.open(href, "_blank", "noopener,noreferrer");
}
