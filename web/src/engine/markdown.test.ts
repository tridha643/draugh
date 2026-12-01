import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown";

describe("markdown", () => {
  it("parses emphasis, code, and only http(s) links", () => {
    expect(parseInline("a **b** *c* `d` [e](https://x.com) [f](javascript:alert(1))")).toEqual([
      { kind: "text", text: "a " },
      { kind: "strong", text: "b" },
      { kind: "text", text: " " },
      { kind: "em", text: "c" },
      { kind: "text", text: " " },
      { kind: "code", text: "d" },
      { kind: "text", text: " " },
      { kind: "link", text: "e", href: "https://x.com" },
      { kind: "text", text: " " },
      { kind: "text", text: "f" },
      { kind: "text", text: ")" },
    ]);
  });

  it("groups X Article blocks: headings, quotes, lists, code, images, rules", () => {
    const md = "# Title\n\nIntro line\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n```\nconst x = 1;\n```\n\n![diagram](https://pbs.twimg.com/a.jpg)\n\n---";
    expect(parseMarkdown(md).map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "list", "quote", "code", "image", "rule"]);
    const [heading, , ul, ol, , code, image] = parseMarkdown(md);
    expect(heading).toMatchObject({ level: 1, inline: [{ kind: "text", text: "Title" }] });
    expect(ul).toMatchObject({ ordered: false, items: [[{ text: "one" }], [{ text: "two" }]] });
    expect(ol).toMatchObject({ ordered: true, items: [[{ text: "first" }], [{ text: "second" }]] });
    expect(code).toEqual({ kind: "code", text: "const x = 1;" });
    expect(image).toEqual({ kind: "image", alt: "diagram", src: "https://pbs.twimg.com/a.jpg" });
  });
});
