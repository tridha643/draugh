import { describe, expect, it } from "vitest";
import { assetAddress } from "./assets.ts";
import { bundleDesign, isDesignFile, isVisiblePath } from "./design-bundle.ts";
import { MAX_CARD_BYTES, MAX_TITLE_CHARS } from "./limits.ts";

const bundle = (files: Record<string, string>, page = "index.html") => {
  const reads: Array<string> = [];
  const design = bundleDesign(page, (path) => {
    reads.push(path);
    const text = files[path];
    if (text === undefined) throw new Error(`${path} is missing`);
    return Buffer.from(text);
  });
  return { ...design, reads };
};
const content = (html: string, files: Record<string, string> = {}): string =>
  bundle({ ...files, "index.html": html }).content;
const data = (mime: string, text: string): string => `data:${mime};base64,${Buffer.from(text).toString("base64")}`;
const address = (text: string, ext: string): string => `/a/${assetAddress(Buffer.from(text), ext).name}`;

describe("bundleDesign media", () => {
  it("uploads media from every attribute the sandbox maps, once per file", () => {
    const { content, uploads, reads } = bundle(
      {
        "pages/a.html":
          `<IMG SRC='../img/a%20b.png?v=2#x' alt="a"><input type=image src=/img/b.jpg>` +
          `<video src="c.mp4" poster = "../img/a b.png"></video><source src="./d.webm">`,
        "img/a b.png": "A",
        "img/b.jpg": "B",
        "pages/c.mp4": "C",
        "pages/d.webm": "D",
      },
      "pages/a.html",
    );
    expect(content).toBe(
      `<IMG SRC="${address("A", "png")}" alt="a"><input type=image src="${address("B", "jpeg")}">` +
        `<video src="${address("C", "mp4")}" poster="${address("A", "png")}"></video><source src="${address("D", "webm")}">`,
    );
    expect([...uploads].map(([name, { contentType, bytes }]) => [`/a/${name}`, contentType, String(bytes)])).toEqual([
      [address("A", "png"), "image/png", "A"],
      [address("B", "jpeg"), "image/jpeg", "B"],
      [address("C", "mp4"), "video/mp4", "C"],
      [address("D", "webm"), "video/webm", "D"],
    ]);
    expect(reads).toEqual(["pages/a.html", "img/a b.png", "img/b.jpg", "pages/c.mp4", "img/a b.png", "pages/d.webm"]);
  });

  it("embeds media where the sandbox maps nothing: srcset, SVG images and style attributes", () => {
    const a = data("image/png", "A");
    const b = data("image/webp", "B");
    const files = { "a.png": "A", "b.webp": "B" };
    expect(content(`<img srcset="a.png, b.webp 2x,https://x.test/c.png 3x">`, files)).toBe(
      `<img srcset="${a}, ${b} 2x,https://x.test/c.png 3x">`,
    );
    expect(content(`<img srcset="\n  a.png 1x,\n  b.webp 2x">`, files)).toBe(`<img srcset="${a} 1x,\n  ${b} 2x">`);
    expect(content(`<source srcset="a.png 640w">`, files)).toBe(`<source srcset="${a} 640w">`);
    expect(content(`<image href="a.png"/><image xlink:href="b.webp"/>`, files)).toBe(
      `<image href="${a}"/><image xlink:href="${b}"/>`,
    );
    expect(content(`<p style="background: url(&quot;a.png&quot;)">`, files)).toBe(`<p style="background: url(${a})">`);
    expect(content(`<p style="content: 'x'; background: url('a.png')">`, files)).toBe(
      `<p style="content: &#39;x&#39;; background: url(${a})">`,
    );
    expect(bundle({ ...files, "index.html": `<p style="background: url(a.png)">` }).uploads.size).toBe(0);
  });

  it("embeds SVGs, which Card pictures can't draw from an upload, and fonts, which can't be uploaded", () => {
    const { content, uploads } = bundle({
      "index.html": `<img src="a.svg#view"><img src="f.ttf">`,
      "a.svg": "S",
      "f.ttf": "T",
    });
    expect(content).toBe(`<img src="${data("image/svg+xml", "S")}#view"><img src="${data("font/ttf", "T")}">`);
    expect(uploads.size).toBe(0);
  });

  it("leaves external and inline references, comments, scripts and other tags exactly as written", () => {
    const html =
      `<!-- <img src="gone.png"> --><img src="https://x.test/a.png"><img src='data:image/png;base64,AA=='>` +
      `<img src="//x.test/a.png"><img src="/a/abc.png"><img src=""><use href="#icon"></use><a href="other.html">x</a>` +
      `<script src="https://unpkg.com/x.js"></script><script>const t = '<img src="gone.png">'; // url(gone.png)\n</script>` +
      `<p title="a &amp; b" style="color: red">x</p><style>/* one\n url(gone.png) */ a { content: "url(gone.png)"; b: 'url(gone.png)'; c: "\\"url(gone.png)"; d: '\\'url(gone.png)' }` +
      ` i { background: url( "https://x.test/a.png" ) }</style>`;
    expect(content(html)).toBe(html);
  });

  it.each([
    [`<script src="app.js"></script>`, "app.js"],
    [`<iframe src="other.html"></iframe>`, "other.html"],
    [`<embed src="a.pdf">`, "a.pdf"],
    [`<object data="a.svg"></object>`, "a.svg"],
    [`<audio src="a.mp3"></audio>`, "a.mp3"],
    [`<track src="a.vtt">`, "a.vtt"],
    [`<use href="icons.svg#x"></use>`, "icons.svg#x"],
    [`<use xlink:href="icons.svg#x"></use>`, "icons.svg#x"],
    [`<img src="secrets.json">`, "secrets.json"],
    [`<img srcset="notes.txt">`, "notes.txt"],
    [`<style>a { background: url(id_rsa) }</style>`, "id_rsa"],
    [`<link rel="stylesheet" href="theme.json">`, "theme.json"],
  ])("refuses %s without publishing its bytes", (html, ref) => {
    expect(() => content(html, { [ref]: "SECRET" })).toThrow(
      `"${ref}" in index.html can't load in a Card. Inline it, or use an image, video, font or stylesheet`,
    );
  });

  it.each(["../a.png", "%2e%2e/a.png", "/../a.png", "x/../../a.png", ".env.png", "x/.git/a.png", "node_modules/a.png"])(
    "never reads %s",
    (ref) => {
      expect(() => content(`<img src="${ref}">`)).toThrow(`"${ref}" in index.html is hidden or outside the folder`);
    },
  );
});

describe("bundleDesign styles", () => {
  it("inlines shared stylesheets with their fonts, images, imports and media", () => {
    const files = {
      "css/app.css": `@import "base.css";@import url(print.css) print;@import url("https://x.test/f.css");b{c:url('../a.svg#v')}`,
      "css/base.css": `@font-face{src:url(f.woff2) format("woff2"),url(f.woff),url(f.ttf),url(f.OTF)}`,
      "css/print.css": `@import 'app.css';p{color:red}`,
      "css/f.woff2": "2",
      "css/f.woff": "1",
      "css/f.ttf": "T",
      "css/f.OTF": "O",
      "a.svg": "S",
    };
    const fonts = `@font-face{src:url(${data("font/woff2", "2")}) format("woff2"),url(${data("font/woff", "1")}),url(${data("font/ttf", "T")}),url(${data("font/otf", "O")})}`;
    const css = `${fonts}@media print {p{color:red}}@import url("https://x.test/f.css");b{c:url(${data("image/svg+xml", "S")}#v)}`;
    expect(content(`<LINK rel="preload StyleSheet" href="css/app.css" media="(width > 1px)">`, files)).toBe(
      `<style media="(width &gt; 1px)">${css}</style>`,
    );
    expect(content(`<style media=all>@import "css/base.css"</style>`, files)).toBe(`<style media=all>${fonts}</style>`);
  });

  it("allows spaces wherever CSS does", () => {
    const files = { "a.css": "a{}", "b.png": "B" };
    expect(content(`<style>@import  url(  "a.css"  )  print ;b{c:url(  b.png  )}</style>`, files)).toBe(
      `<style>@media print {a{}}b{c:url(${data("image/png", "B")})}</style>`,
    );
  });

  it("reads every form of @import that CSS allows, and refuses the rest", () => {
    const files = { "a.css": "a{}" };
    for (const sheet of [`"a.css"`, `'a.css'`, `url(a.css)`, `url( a.css )`, ` url('a.css')`, `/* ; */"a.css"`]) {
      expect(content(`<style>@import${sheet};b{}</style>`, files)).toBe(`<style>a{}b{}</style>`);
      expect(content(`<style>@IMPORT${sheet}/**/print</style>`, files)).toBe(`<style>@media print {a{}}</style>`);
    }
    expect(content(`<style>@import"a.css";</style>`, { "a.css": `@import"b.css";`, "b.css": "b{}" })).toBe(
      `<style>b{}</style>`,
    );
    expect(content(`<style>@import "a.css" screen/**/and (color);</style>`, files)).toBe(
      `<style>@media screen and (color) {a{}}</style>`,
    );
    const external = `<style>@import"https://x.test/a;b.css"/**/print;@import url(https://x.test/a;b.css);b{c:"@import"}</style>`;
    expect(content(`<style>@import url(a;b.css);b{}</style>`, { "a;b.css": "a{}" })).toBe(`<style>a{}b{}</style>`);
    expect(content(external)).toBe(external);
    for (const rule of [
      "@import a.css;",
      "@import;",
      `@import "a.css;`,
      `@import x "a.css";`,
      `@import "a.css" ";"x;`,
    ]) {
      expect(() => content(`<style>${rule}</style>`, files)).toThrow("in index.html needs a plain @import");
    }
    expect(() => content(`<style>@import"gone.css";</style>`)).toThrow("gone.css is missing");
  });

  it("keeps a stylesheet from closing its style element", () => {
    expect(content(`<link rel=stylesheet href=a.css>`, { "a.css": `a{content:"</STYLE><script>"}` })).toBe(
      `<style>a{content:"<\\/STYLE><script>"}</style>`,
    );
  });

  it("leaves other links alone and refuses imports it can't keep the meaning of", () => {
    const html = `<link rel="icon" href="a.ico"><link rel="alternate stylesheet" href="b.css"><link rel="stylesheet" href="https://x.test/c.css"><link href="d.css"><link rel="stylesheet">`;
    expect(content(html)).toBe(html);
    for (const rest of ["layer(x)", "supports(display: grid)", "LAYER"]) {
      expect(() => content(`<style>@import "a.css" ${rest};</style>`, { "a.css": "" })).toThrow(
        `"@import "a.css" ${rest};" in index.html needs a plain @import`,
      );
    }
  });
});

describe("bundleDesign limits and titles", () => {
  it("measures the whole Card in bytes", () => {
    expect(content("é".repeat(MAX_CARD_BYTES / 2))).toHaveLength(MAX_CARD_BYTES / 2);
    expect(() => content(`${"é".repeat(MAX_CARD_BYTES / 2)}x`)).toThrow(
      `index.html is over ${MAX_CARD_BYTES} bytes with its styles, fonts and CSS images`,
    );
  });

  it("stops small files from growing past the limit while it reads them", () => {
    const sheets = Array.from({ length: 40 }, (_, at): [string, string] => [
      `${at}.css`,
      `@import "${at + 1}.css";@import "${at + 1}.css";`,
    ]);
    const files = { ...Object.fromEntries(sheets), "40.css": "" };
    const tooLong = `index.html is over ${MAX_CARD_BYTES} bytes with its styles, fonts and CSS images`;
    expect(() => content(`<link rel=stylesheet href=0.css>`, files)).toThrow(tooLong);

    const rule = `@import "b.css";`;
    const full = { "a.css": rule, "b.css": "b".repeat(MAX_CARD_BYTES - rule.length) };
    expect(content(`<link rel=stylesheet href=a.css>`, full)).toHaveLength(MAX_CARD_BYTES - 1);
    const over = { ...full, "b.css": `${full["b.css"]}b` };
    expect(() => content(`<link rel=stylesheet href=a.css>`, over)).toThrow(tooLong);

    const reads: Array<string> = [];
    const page = `<style>${"a{b:url(a.png)}".repeat(9)}</style>`;
    const read = (path: string) => {
      reads.push(path);
      return Buffer.from(path === "index.html" ? page : "x".repeat(MAX_CARD_BYTES / 4));
    };
    expect(() => bundleDesign("index.html", read)).toThrow(tooLong);
    expect(reads).toHaveLength(4);
  });

  it("takes the title from the page, else the file name", () => {
    const title = (html: string): string => bundle({ "a/b.html": html }, "a/b.html").title;
    expect(title(`<TITLE lang="en">\n Check  &amp;\n out </TITLE>`)).toBe("Check & out");
    expect(title("<title> </title>")).toBe("b.html");
    expect(title("<p>x</p>")).toBe("b.html");
    expect(title(`<title>${"x".repeat(MAX_TITLE_CHARS + 1)}</title>`)).toBe("x".repeat(MAX_TITLE_CHARS));
  });
});

describe("design file names", () => {
  it("covers pages, stylesheets, media and fonts only", () => {
    const names =
      "a.html a.HTM a.css a.CSS a.png a.mp4 a.svg a.WOFF2 a.json a.txt a.pdf a.js a.pem id_rsa a.html.bak a.cssx";
    expect(names.split(" ").filter(isDesignFile)).toEqual(names.split(" ").slice(0, 8));
  });

  it("hides dot names and node_modules at any depth", () => {
    expect(
      ["a/b.png", "a.b/c", ".a/b", "a/.b", "..", "node_modules/a", "a/node_modules"].filter(isVisiblePath),
    ).toEqual(["a/b.png", "a.b/c"]);
  });
});
