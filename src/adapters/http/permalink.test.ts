import { describe, expect, it } from "vitest";
import { permalinkCsp, permalinkHtml } from "./permalink.ts";

const BASE = {
  id: "plan",
  title: 'Launch "plan" <v2>',
  kind: "md",
  publicBase: "https://desk.example/u/tri",
  sandboxOrigin: "https://sandbox.example",
  boardQuery: "",
};

describe("adapters/http/permalink", () => {
  it("renders an escaped, link-preview-ready shell around the sandboxed card", () => {
    const html = permalinkHtml(BASE);
    const title = "Launch &quot;plan&quot; &lt;v2&gt;";
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain(`<title>${title} · Draugh</title>`);
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain('<link rel="canonical" href="https://desk.example/u/tri/p/plan">');
    expect(html).toContain('<meta property="og:type" content="website">');
    expect(html).toContain('<meta property="og:site_name" content="Draugh">');
    expect(html).toContain(`<meta property="og:title" content="${title}">`);
    expect(html).toContain('<meta property="og:description" content="Draugh md card">');
    expect(html).toContain('<meta property="og:url" content="https://desk.example/u/tri/p/plan">');
    expect(html).toContain('<meta property="og:image" content="https://desk.example/u/tri/v1/cards/plan?png=1">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain(`<meta name="twitter:title" content="${title}">`);
    expect(html).toContain('<meta name="twitter:description" content="Draugh md card">');
    expect(html).toContain('<meta name="twitter:image" content="https://desk.example/u/tri/v1/cards/plan?png=1">');
    expect(html).toContain(`<header>${title}</header>`);
    expect(html).toContain(
      `<iframe src="https://sandbox.example/s/plan" title="${title}" sandbox="allow-scripts" loading="eager" name="permalink"></iframe>`,
    );
    expect(html).toContain('<link rel="canonical" href="https://desk.example/u/tri/p/plan">\n<meta property="og:type"');
    expect(html).toContain(
      "<style>html,body{margin:0;height:100%;background:#1b1c1d;color:#e8e8f0;font:400 14px/1.5 system-ui,sans-serif}" +
        "main{display:flex;flex-direction:column;height:100%}" +
        "header{padding:12px 20px;font-weight:500;border-bottom:1px solid #2a2a48}" +
        "iframe{flex:1;width:100%;border:0;background:#fff}</style>",
    );
    expect(html).not.toContain("<script");
  });

  it("carries a non-main board and optional signed render token on the frame URL", () => {
    const html = permalinkHtml({ ...BASE, boardQuery: "?board=side" });
    expect(html).toContain('<link rel="canonical" href="https://desk.example/u/tri/p/plan?board=side">');
    expect(html).toContain(
      '<meta property="og:image" content="https://desk.example/u/tri/v1/cards/plan?png=1&amp;board=side">',
    );
    expect(html).toContain('<iframe src="https://sandbox.example/s/plan?board=side"');
    expect(permalinkHtml({ ...BASE, renderToken: "tok.sig" })).toContain(
      '<iframe src="https://sandbox.example/s/plan?rt=tok.sig"',
    );
    expect(permalinkHtml({ ...BASE, boardQuery: "?board=side", renderToken: "tok.sig" })).toContain(
      '<iframe src="https://sandbox.example/s/plan?board=side&amp;rt=tok.sig"',
    );
  });

  it("only allows inline styles and frames from the sandbox origin", () => {
    expect(permalinkCsp("https://sandbox.example")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-src https://sandbox.example; base-uri 'none'; form-action 'none'",
    );
  });
});
