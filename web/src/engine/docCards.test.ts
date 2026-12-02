import { describe, expect, it } from "vitest";
import { docCardId, docFileKind, docTitle, looksLikeDiff, looksLikeMarkdown, pastedDocKind } from "./docCards";

const PATCH = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-const b = 2;\n+const b = 3;\n";

describe("docCards paste detection", () => {
  it("spots Markdown by heading, fence, table, lists, quotes, and inline structure", () => {
    expect(looksLikeMarkdown("# Launch plan")).toBe(true);
    expect(looksLikeMarkdown("intro\n```ts\nconst a = 1;\n```")).toBe(true);
    expect(looksLikeMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
    expect(looksLikeMarkdown("- one\n- two")).toBe(true);
    expect(looksLikeMarkdown("1. one\n2) two")).toBe(true);
    expect(looksLikeMarkdown("> quoted\nreply")).toBe(true);
    expect(looksLikeMarkdown("see [docs](https://example.com)\nthanks")).toBe(true);
    expect(looksLikeMarkdown("a **bold** claim\nnext line")).toBe(true);
  });

  it("leaves plain prose, one-liners, and single list items alone", () => {
    expect(looksLikeMarkdown("just a sentence")).toBe(false);
    expect(looksLikeMarkdown("a **bold** one-liner")).toBe(false);
    expect(looksLikeMarkdown("first line\nsecond line")).toBe(false);
    expect(looksLikeMarkdown("- only one\nand prose")).toBe(false);
    expect(looksLikeMarkdown("#hashtag\nmore")).toBe(false);
  });

  it("spots git and unified diffs, and prefers diff over Markdown", () => {
    expect(looksLikeDiff(PATCH)).toBe(true);
    expect(looksLikeDiff("--- a.txt\n+++ b.txt\n@@ -1 +1 @@\n-a\n+b\n")).toBe(true);
    expect(looksLikeDiff("--- a.txt\n+++ b.txt\nno hunk")).toBe(false);
    expect(looksLikeDiff("- a\n- b")).toBe(false);
    expect(pastedDocKind(PATCH)).toBe("diff");
    expect(pastedDocKind("# Title\n\n- a\n- b")).toBe("md");
    expect(pastedDocKind("hello")).toBeNull();
  });
});

describe("docCards titles, files, and ids", () => {
  it("titles Markdown by its first # heading, then any heading, then the fallback", () => {
    expect(docTitle("md", "intro\n## Sub\n# **Main** title #", "notes.md")).toBe("Main title");
    expect(docTitle("md", "## Only sub", "notes.md")).toBe("Only sub");
    expect(docTitle("md", "no heading", "notes.md")).toBe("notes.md");
    expect(docTitle("md", `# ${"x".repeat(100)}`, "f")).toHaveLength(80);
  });

  it("titles a diff by its first changed path", () => {
    expect(docTitle("diff", PATCH, "Diff")).toBe("src/a.ts");
    expect(docTitle("diff", "garbage", "change.patch")).toBe("change.patch");
  });

  it("maps dropped file extensions to card kinds", () => {
    expect(docFileKind("README.md")).toBe("md");
    expect(docFileKind("notes.MARKDOWN")).toBe("md");
    expect(docFileKind("fix.diff")).toBe("diff");
    expect(docFileKind("fix.patch")).toBe("diff");
    expect(docFileKind("photo.png")).toBeNull();
    expect(docFileKind("Makefile")).toBeNull();
  });

  it("mints card ids that pass the server's id pattern", () => {
    const id = docCardId("md", () => 0.5);
    expect(id).toBe("md-iiiiiiii");
    expect(docCardId("diff")).toMatch(/^diff-[a-z0-9]{8}$/);
    expect(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(docCardId("md"))).toBe(true);
  });
});
