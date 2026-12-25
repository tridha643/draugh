import { posix } from "node:path";
import { assetAddress, type AssetUpload } from "./assets.ts";
import { escapeHtml, unescapeHtml } from "./html-escape.ts";
import { assetExtensionForMime, assetMimeForFilename, MAX_CARD_BYTES, MAX_TITLE_CHARS } from "./limits.ts";

const FONT_MIMES: ReadonlyMap<string, string> = new Map([
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
]);

const mediaTypeOf = (path: string): string | undefined =>
  assetMimeForFilename(path)?.match(/(?:image|video)\/.*/)?.[0] ?? FONT_MIMES.get(posix.extname(path).toLowerCase());

export const isDesignPage = (path: string): boolean => /\.html?$/i.test(path);
const isStylesheet = (path: string): boolean => /\.css$/i.test(path);
export const isDesignFile = (path: string): boolean =>
  isDesignPage(path) || isStylesheet(path) || mediaTypeOf(path) !== undefined;

export const isVisiblePath = (path: string): boolean =>
  path.split("/").every((part) => !part.startsWith(".") && part !== "node_modules");

export interface DesignBundle {
  readonly title: string;
  readonly content: string;
  readonly uploads: ReadonlyMap<string, AssetUpload>;
}

const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/a\/|#|$)/i;

const localPath = (from: string, ref: string): string => {
  const plain = decodeURIComponent(ref.replace(/[?#].*/, ""));
  const path = posix.normalize(plain.startsWith("/") ? plain.slice(1) : posix.join(posix.dirname(from), plain));
  if (!isVisiblePath(path)) throw new Error(`"${ref}" in ${from} is hidden or outside the folder`);
  return path;
};

const unquote = (value: string): string => value.replace(/^["']|["']$/g, "").trim();

const CSS_TOKEN_RE =
  /\/\*[\s\S]*?\*\/|@import(?:\/\*[\s\S]*?\*\/|"[^"]*"|'[^']*'|url\([^)"']*\)|[^;"'])*;?|\burl\(\s*("[^"]*"|'[^']*'|[^\s"')]+)\s*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi;
const IMPORT_RE = /@import\s*(?:url\(\s*)?("[^"]*"|'[^']*'|(?<=url\(\s*)[^\s"')]+)\s*\)?([^;]*);?$/i;

const ATTRS = `(?:"[^"]*"|'[^']*'|[^"'>])*`;
const HTML_TOKEN_RE = new RegExp(
  `<!--[\\s\\S]*?-->|<(style|script)\\b${ATTRS}>([\\s\\S]*?)(?=</\\1)|<([a-z][a-z0-9-]*)\\b${ATTRS}>`,
  "gi",
);
const ATTR_RE = /([^\s"'<>/=]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/g;
const SRCSET_RE = /((?:^|,)\s*)([^\s,]\S*[^\s,])/g;

type Rewrite = (from: string, value: string) => string;

const unloadable = (from: string, ref: string): Error =>
  new Error(`"${ref}" in ${from} can't load in a Card. Inline it, or use an image, video, font or stylesheet`);

const refuseReference: Rewrite = (from, ref) => {
  if (EXTERNAL_RE.test(ref)) return ref;
  throw unloadable(from, ref);
};

const overLimit = (page: string): Error =>
  new Error(`${page} is over ${MAX_CARD_BYTES} bytes with its styles, fonts and CSS images`);

const attributesOf = (tag: string): ReadonlyMap<string, string> => {
  const attributes = new Map<string, string>();
  tag.replace(ATTR_RE, (attr: string, name: string, quoted: string) => {
    attributes.set(name.toLowerCase(), unescapeHtml(unquote(quoted)));
    return attr;
  });
  return attributes;
};

const titleOf = (path: string, html: string): string => {
  const text = /<title\b[^>]*>([^<]*)/i.exec(html)?.[1] ?? "";
  return (unescapeHtml(text).replace(/\s+/g, " ").trim() || posix.basename(path)).slice(0, MAX_TITLE_CHARS);
};

export const bundleDesign = (page: string, read: (path: string) => Uint8Array): DesignBundle => {
  const uploads = new Map<string, AssetUpload>();
  const readText = (path: string): string => new TextDecoder().decode(read(path));

  // why: a few small files that import each other twice can grow without end, so parts are counted as they are added.
  let inlined = 0;
  const countInlined = (text: string): string => {
    inlined += text.length;
    if (inlined > MAX_CARD_BYTES) throw overLimit(page);
    return text;
  };

  const loadMedia = (from: string, ref: string): AssetUpload => {
    const path = localPath(from, ref);
    const contentType = mediaTypeOf(path);
    if (contentType === undefined) throw unloadable(from, ref);
    return { contentType, bytes: read(path) };
  };

  // why: the sandbox only maps quoted `src` and `poster` paths to the asset origin, so other references carry their bytes.
  const embedMedia: Rewrite = (from, ref) => {
    if (EXTERNAL_RE.test(ref)) return ref;
    const { contentType, bytes } = loadMedia(from, ref);
    return countInlined(
      `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}${ref.replace(/[^#]*/, "")}`,
    );
  };

  // why: Card pictures can't draw an uploaded SVG.
  const uploadMedia: Rewrite = (from, ref) => {
    if (EXTERNAL_RE.test(ref)) return ref;
    const media = loadMedia(from, ref);
    const ext = assetExtensionForMime(media.contentType);
    if (ext === null || ext === "svg") return embedMedia(from, ref);
    const { name } = assetAddress(media.bytes, ext);
    uploads.set(name, media);
    return `/a/${name}`;
  };

  const inlineSheet = (from: string, ref: string, importers: ReadonlyArray<string>): string => {
    const path = localPath(from, ref);
    if (!isStylesheet(path)) throw unloadable(from, ref);
    if (importers.includes(path)) return "";
    return bundleCss(path, countInlined(readText(path)), [...importers, path]).replace(/<\/(?=style)/gi, "<\\/");
  };

  const inlineImport = (from: string, rule: string, importers: ReadonlyArray<string>): string => {
    const plain = rule.replace(/\/\*[\s\S]*?\*\//g, " ");
    if (!IMPORT_RE.test(plain) || /\b(?:layer|supports)\b/i.test(plain.replace(IMPORT_RE, "$2"))) {
      throw new Error(`"${rule}" in ${from} needs a plain @import`);
    }
    return plain.replace(IMPORT_RE, (_match, sheet: string, conditions: string) => {
      const ref = unquote(sheet);
      const media = conditions.trim();
      if (EXTERNAL_RE.test(ref)) return rule;
      const css = inlineSheet(from, ref, importers);
      return media === "" ? css : `@media ${media} {${css}}`;
    });
  };

  const bundleCss = (from: string, css: string, importers: ReadonlyArray<string> = []): string =>
    css.replace(CSS_TOKEN_RE, (token: string, file: string | undefined) => {
      if (/^@import/i.test(token)) return inlineImport(from, token, importers);
      if (file === undefined) return token;
      const ref = unquote(file);
      const url = embedMedia(from, ref);
      return url === ref ? token : `url(${url})`;
    });

  const embedSrcset: Rewrite = (from, value) =>
    value.replace(SRCSET_RE, (_match, before: string, ref: string) => `${before}${embedMedia(from, ref)}`);

  const rewrites: ReadonlyMap<string, Rewrite> = new Map([
    ["img src", uploadMedia],
    ["input src", uploadMedia],
    ["source src", uploadMedia],
    ["video src", uploadMedia],
    ["video poster", uploadMedia],
    ["img srcset", embedSrcset],
    ["source srcset", embedSrcset],
    ["image href", embedMedia],
    ["image xlink:href", embedMedia],
    ["audio src", refuseReference],
    ["embed src", refuseReference],
    ["iframe src", refuseReference],
    ["object data", refuseReference],
    ["script src", refuseReference],
    ["track src", refuseReference],
    ["use href", refuseReference],
    ["use xlink:href", refuseReference],
  ]);

  const rewriteTag = (tag: string, tagName: string): string =>
    tag.replace(ATTR_RE, (attr: string, name: string, quoted: string) => {
      const key = name.toLowerCase();
      const rewrite = key === "style" ? bundleCss : rewrites.get(`${tagName.toLowerCase()} ${key}`);
      const value = unescapeHtml(unquote(quoted));
      const next = rewrite === undefined ? value : rewrite(page, value);
      return next === value ? attr : `${name}="${escapeHtml(next)}"`;
    });

  const inlineLink = (tag: string): string => {
    const attributes = attributesOf(tag);
    const rel = attributes.get("rel")?.toLowerCase().split(/\s/);
    const ref = attributes.get("href");
    if (!rel?.includes("stylesheet") || rel.includes("alternate")) return tag;
    if (ref === undefined || EXTERNAL_RE.test(ref)) return tag;
    const media = attributes.get("media");
    return `<style${media === undefined ? "" : ` media="${escapeHtml(media)}"`}>${inlineSheet(page, ref, [])}</style>`;
  };

  const html = readText(page);
  const content = html.replace(
    HTML_TOKEN_RE,
    (token: string, rawName: string | undefined, text: string, tagName: string | undefined) => {
      if (tagName !== undefined) {
        return tagName.toLowerCase() === "link" ? inlineLink(token) : rewriteTag(token, tagName);
      }
      if (rawName === undefined) return token;
      const open = rewriteTag(token.slice(0, token.length - text.length), rawName);
      return `${open}${rawName.toLowerCase() === "style" ? bundleCss(page, text) : text}`;
    },
  );
  if (Buffer.byteLength(content) > MAX_CARD_BYTES) throw overLimit(page);
  return { title: titleOf(page, html), content, uploads };
};
