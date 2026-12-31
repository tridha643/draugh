import { describe, expect, it } from "vitest";
import { joinMarkdown, moveBlock } from "./markdown-blocks.ts";
import { editMarkdown, markdownBlocks } from "./markdown-edit.ts";

describe("Markdown block editing", () => {
  it("round-trips indentation, hard breaks, adjacent headings and blank lines", () => {
    const text = "\r\n  # A\r\nBody  \r\nnext\r\n\r\n    code\r\n\r\n    still code\r\n\r\n";
    const blocks = markdownBlocks(text);
    expect(blocks.map((b) => b.text)).toEqual(["  # A", "Body  \r\nnext", "    code\r\n\r\n    still code"]);
    expect(joinMarkdown(text, blocks)).toBe(text);
  });

  it("preserves untouched mixed endings and normalizes new text to the document", () => {
    const source = "\r\n# First\r\nBody\nnext\r\n\r\n\r\nTail\r\n  ";
    const blocks = markdownBlocks(source);
    expect(joinMarkdown(source, blocks)).toBe(source);
    expect(joinMarkdown(source, [blocks[0]!, { ...blocks[1], text: "New\nline" }, blocks[2]!])).toBe(
      "\r\n# First\r\n\r\nNew\r\nline\r\n\r\n\r\nTail\r\n  ",
    );
    expect(joinMarkdown(source, moveBlock(blocks, 0, 2))).toBe("Body\nnext\r\n\r\n\r\nTail\r\n\r\n# First\r\n  ");
    expect(joinMarkdown(source, moveBlock(blocks, 1, 1))).toBe(source);
    expect(moveBlock([], 0, 0)).toEqual([]);
  });

  it("preserves leading blank lines and hard breaks without adding trailing lines", () => {
    for (const source of ["\n# Title", "One  ", "\n", "Body\n# Heading", "first\n\nsecond\n  \n"]) {
      expect(joinMarkdown(source, markdownBlocks(source))).toBe(source);
    }
  });

  it("keeps trailing spaces with the final block when it moves", () => {
    const source = "One\n\nTwo  \n\n";
    expect(editMarkdown(source, { op: "move", index: 1, to: 0 })).toEqual({ content: "Two  \n\nOne\n\n" });
  });

  it("does not append a second copy of blank lines inside an open fence", () => {
    const source = "~~~ts\nx\n\n";
    expect(joinMarkdown(source, markdownBlocks(source))).toBe(source);
  });

  it("moves nested lists, tables, quotes and fenced diagrams as intact blocks", () => {
    const parts = [
      "# Guide",
      "- One\n  - Two\n\n- Three",
      "| a | b |\n| --- | --- |\n| 1 | 2 |",
      "> hi\n> there",
      "```mermaid\nflowchart TD\n\nA --> B\n```",
    ];
    const source = parts.join("\n\n");
    const blocks = markdownBlocks(source);
    expect(blocks.map((b) => b.text)).toEqual(parts);
    const moved = moveBlock(blocks, 4, 1);
    expect(joinMarkdown(source, moved)).toBe([parts[0], parts[4], ...parts.slice(1, 4)].join("\n\n"));
    expect(joinMarkdown(source, moveBlock(moved, 1, 4))).toBe(source);
  });

  it("separates inserted and rewritten paragraphs and removes emptied blocks", () => {
    const source = "# Title\nBody\n\nTail\n";
    const [first, body, last] = markdownBlocks(source);
    expect(joinMarkdown(source, [{ ...first, text: "Lead" }, body!, { text: "New" }, { ...last, text: "" }])).toBe(
      "Lead\n\nBody\n\nNew\n",
    );
  });
});

describe("Markdown block operations", () => {
  const source = "One\n\nTwo\n\nThree";
  it("inserts at the beginning or end, replaces, moves up and deletes", () => {
    expect(editMarkdown(source, { op: "insert", index: 0, text: "$x$" })).toEqual({
      content: "$x$\n\n" + source,
    });
    expect(editMarkdown(source, { op: "insert", index: 3, text: "Four" })).toEqual({
      content: source + "\n\nFour",
    });
    expect(editMarkdown(source, { op: "replace", index: 1, text: "**2**" })).toEqual({
      content: "One\n\n**2**\n\nThree",
    });
    expect(editMarkdown(source, { op: "move", index: 2, to: 0 })).toEqual({
      content: "Three\n\nOne\n\nTwo",
    });
    expect(editMarkdown(source, { op: "delete", index: 0 })).toEqual({ content: "Two\n\nThree" });
    expect(editMarkdown("", { op: "insert", index: 0, text: "Title" })).toEqual({ content: "Title" });
  });

  it("rejects invalid positions and blank replacements", () => {
    expect(editMarkdown(source, { op: "insert", index: 4, text: "oops" })).toEqual({
      error: "Block index out of range.",
    });
    for (const to of [3, 4]) {
      expect(editMarkdown(source, { op: "move", index: 1, to })).toEqual({
        error: "Move destination out of range.",
      });
    }
    expect(editMarkdown(source, { op: "replace", index: 0, text: "  " })).toEqual({
      error: "Provide nonempty Markdown or a valid source card.",
    });
  });
});
