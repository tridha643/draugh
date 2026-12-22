export const CDN_ALLOWLIST = [
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
] as const;

export const allowedParentOrigins = (
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
): ReadonlyArray<string> => [...new Set([mainOrigin, ...extraParentOrigins])];

export const sandboxCsp = (
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
  externalAssetOrigin?: string,
): string => {
  const cdns = CDN_ALLOWLIST.join(" ");
  const scriptAndStyle = externalAssetOrigin === undefined ? cdns : `${externalAssetOrigin} ${cdns}`;
  const ancestors = allowedParentOrigins(mainOrigin, extraParentOrigins).join(" ");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${scriptAndStyle}`,
    `style-src 'unsafe-inline' ${scriptAndStyle}`,
    `font-src ${cdns} data:`,
    `img-src https: ${ancestors} data: blob:`,
    `media-src https: ${ancestors} data: blob:`,
    "connect-src 'none'",
    "frame-src https: http:",
    `frame-ancestors ${ancestors}`,
    "base-uri 'none'",
    "form-action 'none'",
    "sandbox allow-scripts",
  ].join("; ");
};

const MAX_CSP_CACHE_ENTRIES = 64;

export const cachedCsp = (
  cache: Map<string, string>,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string => {
  const key = JSON.stringify([mainOrigin, externalAssetOrigin, extraParentOrigins]);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const csp = sandboxCsp(mainOrigin, extraParentOrigins, externalAssetOrigin);
  if (cache.size !== MAX_CSP_CACHE_ENTRIES) cache.set(key, csp);
  return csp;
};
