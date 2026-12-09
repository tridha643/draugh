import { describe, expect, it } from "vitest";
import { makeXPostSnapshot } from "../../test/fakes.ts";
import { HTML_SUMMARY_CHARS, cardMarkdown, type MarkdownCard } from "./markdown-export.ts";

const LIVE = { liveUrl: "http://127.0.0.1:4243/s/hero" };

const card = (kind: MarkdownCard["kind"], content: string, title = "Hero"): MarkdownCard => ({ kind, title, content });

describe("domain/markdown-export cardMarkdown", () => {
  it("returns a md card's own document, trimmed, with one trailing newline and no added heading", () => {
    expect(cardMarkdown(card("md", "\n# Plan\n\n- a\n- b\n\n"), LIVE)).toBe("# Plan\n\n- a\n- b\n");
    expect(cardMarkdown(card("md", "   "), LIVE)).toBe("\n");
  });

  it("fences a diff under its title and drops trailing newlines inside the fence", () => {
    expect(cardMarkdown(card("diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n\n\n", "Fix x"), LIVE)).toBe(
      "## Fix x\n\n```diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n```\n",
    );
  });

  it("fences a shader as glsl", () => {
    expect(cardMarkdown(card("shader", "void main() {}", "Glow"), LIVE)).toBe(
      "## Glow\n\n```glsl\nvoid main() {}\n```\n",
    );
  });

  it("grows the fence past the longest backtick run in the body", () => {
    expect(cardMarkdown(card("diff", "+a `b` c"), LIVE)).toContain("\n```diff\n+a `b` c\n```\n");
    expect(cardMarkdown(card("diff", "+```ts\n+x\n+```"), LIVE)).toBe("## Hero\n\n````diff\n+```ts\n+x\n+```\n````\n");
    expect(cardMarkdown(card("diff", "+````` and ```"), LIVE)).toContain("\n``````diff\n");
  });

  it("links an html card to its live render and summarizes only its visible text", () => {
    const html = [
      "<style>.a{color:red}</style>",
      "<SCRIPT type='module'>window.secret = 1</SCRIPT >",
      "<main><h1>Retry&nbsp;flow</h1>\n<p>Tom &amp; Jerry &lt;b&gt; &quot;q&quot; &#39;s&#39; &copy;</p></main>",
    ].join("\n");
    expect(cardMarkdown(card("html", html), LIVE)).toBe(
      `## Hero\n\n[Open live card](${LIVE.liveUrl})\n\n> Retry flow Tom & Jerry <b> "q" 's' &copy;\n`,
    );
  });

  it("keeps text between separate script blocks and notes an html card with no text", () => {
    expect(cardMarkdown(card("html", "<script>a()</script>kept<script>b()</script>"), LIVE)).toContain("\n> kept\n");
    expect(cardMarkdown(card("html", "<p>one</p><p>two</p>before<script>x()</script>after"), LIVE)).toContain(
      "\n> one two before after\n",
    );
    expect(cardMarkdown(card("html", "<svg><path d='M0 0'/></svg><script>draw()</script>"), LIVE)).toBe(
      `## Hero\n\n[Open live card](${LIVE.liveUrl})\n\n_Live HTML card with no text content._\n`,
    );
  });

  it("clips an html summary to HTML_SUMMARY_CHARS with an ellipsis", () => {
    expect(HTML_SUMMARY_CHARS).toBe(600);
    const exact = "x".repeat(HTML_SUMMARY_CHARS);
    expect(cardMarkdown(card("html", `<p>${exact}</p>`), LIVE)).toContain(`\n> ${exact}\n`);
    const clipped = cardMarkdown(card("html", `<p>${exact}y</p>`), LIVE);
    expect(clipped).toContain(`\n> ${"x".repeat(HTML_SUMMARY_CHARS - 1)}…\n`);
  });

  it("writes an image card as a Markdown image, falling back to the title for missing or empty alt text", () => {
    const image = (fields: Record<string, unknown>): string => JSON.stringify({ url: "/a/shot.png", ...fields });
    expect(cardMarkdown(card("image", image({ alt: "Login [v2] screen", naturalWidth: 10 })), LIVE)).toBe(
      "## Hero\n\n![Login v2 screen](/a/shot.png)\n",
    );
    expect(cardMarkdown(card("image", image({ alt: "" })), LIVE)).toContain("![Hero](/a/shot.png)");
    expect(cardMarkdown(card("image", image({})), LIVE)).toContain("![Hero](/a/shot.png)");
  });

  it("falls back to fenced JSON when image or x-post content does not decode", () => {
    expect(cardMarkdown(card("image", '{"alt":"no url"}'), LIVE)).toBe('## Hero\n\n```json\n{"alt":"no url"}\n```\n');
    expect(cardMarkdown(card("x-post", "not json"), LIVE)).toBe("## Hero\n\n```json\nnot json\n```\n");
  });

  it("flattens an x-post into byline, text, quote, article, thread, and media", () => {
    const post = makeXPostSnapshot("111", {
      text: "Shipping today",
      quoteText: "line one\nline two",
      articleMarkdown: "# Article\n\nBody",
      thread: [
        { id: makeXPostSnapshot("112").id, authorHandle: "bob", text: "First reply" },
        { id: makeXPostSnapshot("113").id, authorHandle: null, text: "Second reply" },
      ],
      mediaUrls: ["https://pbs.twimg.com/a.jpg", "https://pbs.twimg.com/b.jpg"],
    });
    expect(cardMarkdown(card("x-post", JSON.stringify(post), "@alice · 111"), LIVE)).toBe(
      [
        "## @alice · 111",
        "**Alice** (@alice) · [View on X](https://x.com/alice/status/111)",
        "Shipping today",
        "> line one\n> line two",
        "# Article\n\nBody",
        "**@bob**: First reply",
        "**@unknown**: Second reply",
        "![media](https://pbs.twimg.com/a.jpg)",
        "![media](https://pbs.twimg.com/b.jpg)",
        "",
      ]
        .join("\n\n")
        .replace(/\n\n$/, "\n"),
    );
  });

  it("omits the absent parts of a bare x-post and names an unknown author", () => {
    const post = makeXPostSnapshot("111", { authorHandle: null, authorName: null, text: null });
    expect(cardMarkdown(card("x-post", JSON.stringify(post), "post"), LIVE)).toBe(
      "## post\n\n**Unknown** (@unknown) · [View on X](https://x.com/alice/status/111)\n",
    );
  });
});
