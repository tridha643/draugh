import type { IncomingMessage } from "node:http";
import { stripBasePath } from "./access.ts";

export interface ParsedUrl {
  readonly pathname: string;
  readonly rawQuery: string;
  readonly searchParams: () => URLSearchParams;
}

const URL_BASE = "http://desk.invalid";

const trimTrailingSlashes = (pathname: string): string => {
  let end = pathname.length;
  while (end > 1 && pathname.charCodeAt(end - 1) === 47) end -= 1;
  return end === pathname.length ? pathname : pathname.slice(0, end);
};

const makeParsedUrl = (pathname: string, rawQuery: string): ParsedUrl => {
  let cached: URLSearchParams | null = null;
  return {
    pathname: trimTrailingSlashes(pathname || "/"),
    rawQuery,
    searchParams: () => {
      cached ??= new URLSearchParams(rawQuery);
      return cached;
    },
  };
};

const requestUrl = (req: IncomingMessage): ParsedUrl => {
  const raw = req.url ?? "/";
  if (raw.startsWith("/")) {
    const q = raw.indexOf("?");
    return q === -1 ? makeParsedUrl(raw, "") : makeParsedUrl(raw.slice(0, q), raw.slice(q + 1));
  }
  const url = URL.parse(raw, URL_BASE) ?? new URL(URL_BASE);
  return makeParsedUrl(url.pathname, url.search.startsWith("?") ? url.search.slice(1) : "");
};

/** The request URL with the public `basePath` prefix removed, so routes match below a mount point. */
export const routedUrl = (req: IncomingMessage, basePath: string): ParsedUrl => {
  const url = requestUrl(req);
  return { ...url, pathname: stripBasePath(url.pathname, basePath) };
};
