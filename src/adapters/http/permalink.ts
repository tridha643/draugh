import { escapeHtml } from "../../domain/views.ts";

export interface PermalinkInput {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  /** Public origin plus `basePath`, e.g. `https://desk.example/u/tri`. */
  readonly publicBase: string;
  readonly sandboxOrigin: string;
  /** `""` on board `main`, else `?board=<id>`. */
  readonly boardQuery: string;
  /** Short-lived signed render token when `publicRead === "off"`, appended as `rt=...` on the sandbox iframe. */
  readonly renderToken?: string | undefined;
}

const boardParam = (boardQuery: string): string => (boardQuery === "" ? "" : `&${boardQuery.slice(1)}`);

const sandboxQuery = (boardQuery: string, renderToken: string | undefined): string => {
  if (renderToken === undefined) return boardQuery;
  return `${boardQuery}${boardQuery === "" ? "?" : "&"}rt=${encodeURIComponent(renderToken)}`;
};

/** Link-preview tags: canonical URL, OpenGraph, and a large Twitter card over the card's PNG snapshot. */
const previewHead = (input: PermalinkInput): string => {
  const canonical = escapeHtml(`${input.publicBase}/p/${input.id}${input.boardQuery}`);
  const image = escapeHtml(`${input.publicBase}/v1/cards/${input.id}?png=1${boardParam(input.boardQuery)}`);
  const title = escapeHtml(input.title);
  const description = escapeHtml(`Draugh ${input.kind} card`);
  return [
    `<link rel="canonical" href="${canonical}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Draugh">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${canonical}">`,
    `<meta property="og:image" content="${image}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<meta name="twitter:image" content="${image}">`,
  ].join("\n");
};

const PERMALINK_CSS =
  "html,body{margin:0;height:100%;background:#101028;color:#e8e8f0;font:400 14px/1.5 system-ui,sans-serif}" +
  "main{display:flex;flex-direction:column;height:100%}" +
  "header{padding:12px 20px;font-weight:500;border-bottom:1px solid #2a2a48}" +
  "iframe{flex:1;width:100%;border:0;background:#fff}";

/** `GET /p/:id`: a standalone, shareable page around one card's sandboxed `/s/:id` render. */
export const permalinkHtml = (input: PermalinkInput): string => {
  const src = escapeHtml(`${input.sandboxOrigin}/s/${input.id}${sandboxQuery(input.boardQuery, input.renderToken)}`);
  const title = escapeHtml(input.title);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} · Draugh</title>
${previewHead(input)}
<style>${PERMALINK_CSS}</style>
</head>
<body>
<main>
<header>${title}</header>
<iframe src="${src}" title="${title}" sandbox="allow-scripts" loading="eager"></iframe>
</main>
</body>
</html>
`;
};

/** The permalink only frames the sandbox origin and loads no script of its own. */
export const permalinkCsp = (sandboxOrigin: string): string =>
  `default-src 'none'; style-src 'unsafe-inline'; frame-src ${sandboxOrigin}; base-uri 'none'; form-action 'none'`;
