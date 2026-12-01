import { describe, expect, it } from "vitest";
import { renderArticleMarkdown } from "./article.ts";

describe("domain/article", () => {
  describe("renderArticleMarkdown", () => {
    it("returns null fields for non-object or invalid article input", () => {
      expect(renderArticleMarkdown(null)).toEqual({ title: null, markdown: null, urls: [] });
      expect(renderArticleMarkdown("bad")).toEqual({ title: null, markdown: null, urls: [] });
    });

    it("falls back to preview_text when blocks are empty or render empty", () => {
      expect(renderArticleMarkdown({ title: "  My Essay  ", preview_text: "Preview copy" })).toEqual({
        title: "My Essay",
        markdown: "Preview copy",
        urls: [],
      });
      expect(
        renderArticleMarkdown({
          title: "Empty Blocks",
          preview_text: "Fallback preview",
          content: { blocks: [{ type: "unstyled", text: "   " }], entityMap: null },
        }),
      ).toEqual({ title: "Empty Blocks", markdown: "Fallback preview", urls: [] });
    });

    it("renders Draft.js blocks, inline links, ordered lists, atomic markdown/tweet, and array entityMap", () => {
      const rendered = renderArticleMarkdown({
        title: "Architecture Notes",
        content: {
          blocks: [
            { type: "header-one", text: "Top Heading" },
            { type: "header-two", text: "Sub Heading" },
            { type: "header-three", text: "Minor Heading" },
            { type: "blockquote", text: "A sharp quote" },
            { type: "unordered-list-item", text: "Bullet item" },
            { type: "ordered-list-item", text: "Step A" },
            { type: "ordered-list-item", text: "Step B" },
            {
              text: "Check Docs and Repo now",
              entityRanges: [
                { key: 0, offset: 6, length: 4 },
                { key: "1", offset: 15, length: 4 },
                { key: "missing", offset: 0, length: 2 },
                { key: "zeroLen", offset: 0, length: 0 },
              ],
              data: { urls: [{ text: "https://example.org/spec" }, { text: "not-a-url" }] },
            },
            { type: "ordered-list-item", text: "Reset counter" },
            { type: "atomic", entityRanges: [{ key: "2" }, { key: 3 }, { key: "unknown" }, { key: "other" }] },
          ],
          entityMap: [
            { key: 0, value: { type: "LINK", data: { url: "https://effect.website/docs" } } },
            { key: "1", type: "LINK", data: { url: "https://github.com/tridha643/x-bookmarks" } },
            { key: "2", value: { type: "MARKDOWN", data: { markdown: "```ts\nconst x = 1;\n```" } } },
            { key: 3, value: { type: "TWEET", data: { tweetId: 999888 } } },
            { key: "zeroLen", value: { type: "LINK", data: { url: "https://ignored.example" } } },
            { key: "other", value: { type: "IMAGE", data: {} } },
          ],
        },
      });

      expect(rendered.title).toBe("Architecture Notes");
      expect(rendered.markdown).toBe(
        [
          "# Top Heading",
          "## Sub Heading",
          "### Minor Heading",
          "> A sharp quote",
          "- Bullet item",
          "1. Step A",
          "2. Step B",
          "Check [Docs](https://effect.website/docs) and [Repo](https://github.com/tridha643/x-bookmarks) now",
          "1. Reset counter",
          "```ts\nconst x = 1;\n```",
          "[Embedded post: https://x.com/i/status/999888]",
        ].join("\n\n"),
      );
      expect(rendered.urls).toEqual([
        "https://effect.website/docs",
        "https://github.com/tridha643/x-bookmarks",
        "https://ignored.example",
        "https://example.org/spec",
        "https://x.com/i/status/999888",
      ]);

      // Edge cases: block without text, entities with null data / missing markdown / missing tweetId
      const edgeArticle = renderArticleMarkdown({
        title: "Edges",
        content: {
          blocks: [{ type: "unstyled" }, { type: "atomic", entityRanges: [{ key: "mNull" }, { key: "tNull" }] }],
          entityMap: [
            { key: "lNull", value: { type: "LINK", data: null } },
            { key: "mNull", value: { type: "MARKDOWN", data: { markdown: "   " } } },
            { key: "tNull", value: { type: "TWEET", data: { tweetId: null } } },
          ],
        },
      });
      expect(edgeArticle).toEqual({ title: "Edges", markdown: null, urls: [] });
    });

    it("supports object-shaped entityMap", () => {
      const rendered = renderArticleMarkdown({
        title: "Obj Map",
        content: {
          blocks: [{ type: "unstyled", text: "Visit site", entityRanges: [{ key: "k0", offset: 6, length: 4 }] }],
          entityMap: { k0: { type: "LINK", data: { url: "https://orama.com" } } },
        },
      });
      expect(rendered.markdown).toBe("Visit [site](https://orama.com)");
      expect(rendered.urls).toEqual(["https://orama.com"]);
    });
  });

  it("keeps only http(s) data urls and resolves numeric entity keys", () => {
    const rendered = renderArticleMarkdown({
      title: "   ",
      content: {
        blocks: [
          {
            type: "unstyled",
            text: "plain",
            data: { urls: [{ text: "ftp://nope" }, { text: "http://ok.example" }, {}] },
          },
          { type: "atomic", entityRanges: [{ key: 7 }] },
        ],
        entityMap: { "7": { type: "TWEET", data: { tweetId: "42" } } },
      },
    });
    expect(rendered).toEqual({
      title: null,
      markdown: "plain\n\n[Embedded post: https://x.com/i/status/42]",
      urls: ["http://ok.example", "https://x.com/i/status/42"],
    });
  });

  it("links only LINK entities with a url and positive length, defaulting a missing offset to 0", () => {
    const rendered = renderArticleMarkdown({
      content: {
        blocks: [
          { text: "start here", entityRanges: [{ key: "a", length: 5 }] },
          { text: "", entityRanges: [] },
          { text: "no url", entityRanges: [{ key: "b", offset: 0, length: 2 }] },
          { text: "mention", entityRanges: [{ key: "c", offset: 0, length: 7 }] },
          { text: "negative", entityRanges: [{ key: "a", offset: 3, length: -2 }] },
          { text: "no length", entityRanges: [{ key: "a", offset: 0 }] },
        ],
        entityMap: {
          a: { type: "LINK", data: { url: "https://a.example" } },
          b: { type: "LINK", data: { url: null } },
          c: { type: "MENTION", data: { url: "https://c.example" } },
        },
      },
    });
    expect(rendered.markdown).toBe(
      ["[start](https://a.example) here", "no url", "mention", "negative", "no length"].join("\n\n"),
    );
  });

  it("renders atomic entities only for MARKDOWN and TWEET with an id", () => {
    const rendered = renderArticleMarkdown({
      content: {
        blocks: [{ type: "atomic", entityRanges: [{ key: "i" }, { key: "t" }, { key: "m" }] }],
        entityMap: {
          i: { type: "IMAGE", data: { markdown: "![x](y)", tweetId: "5" } },
          t: { type: "TWEET", data: {} },
          m: { type: "MARKDOWN", data: { markdown: "**kept**" } },
        },
      },
    });
    expect(rendered).toEqual({ title: null, markdown: "**kept**", urls: [] });
  });
});
