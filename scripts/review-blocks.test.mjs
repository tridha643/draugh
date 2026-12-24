import { expect, test } from "vitest";
import { blocksInCard, nameSentence, renderBlocks } from "./review-blocks.mjs";

const block = (id, values, extra = {}) => ({
  id,
  kind: "Action",
  title: id,
  rows: [{ label: "Changes", style: "names", values }],
  ...extra,
});
const sections = (card) =>
  new Map(
    Array.from(card.matchAll(/<section[^]*?data-draugh-target="([^"]+)"[^]*?<\/section>/g), ([html, id]) => [id, html]),
  );

test("round-trips its blocks and keeps their text as text", () => {
  const blocks = [block("send", ["</script><img src=x>"])];
  const card = renderBlocks(blocks);
  expect(blocksInCard(card)).toEqual(blocks);
  expect(card).not.toContain("<img");
  expect(card).not.toMatch(/New|Changed/);
});

test("marks only what changed since the earlier card", () => {
  const before = [
    block("send", ["a", "b"]),
    block("pick", ["c"]),
    block("drop", ["d"]),
    block("rule", ["e"], { status: "Broken" }),
  ];
  const after = [
    block("send", ["b", "x"]),
    block("pick", ["c"]),
    block("add", ["f"]),
    block("rule", ["e"], { status: "Holds" }),
  ];
  const card = renderBlocks(after, blocksInCard(renderBlocks(before)));
  const views = sections(card);
  expect(views.get("send")).toContain("<em>Changed</em>");
  expect(views.get("send")).toContain('<s class="names">a</s><span class="names">b</span><ins class="names">x</ins>');
  expect(views.get("pick")).not.toMatch(/<em>|<s |<ins /);
  expect(views.get("add")).toContain("<em>New</em>");
  expect(views.get("rule")).toContain("<b>Broken → Holds</b>");
  expect(views.get("rule")).not.toContain("<em>");
  expect(card).toContain("Removed since the last review: drop");
});

test("keeps showing a row that was removed", () => {
  const gone = { ...block("send", []), rows: [] };
  expect(renderBlocks([gone], [block("send", ["a"])])).toContain('<dt>Changes</dt><dd><s class="names">a</s></dd>');
});

test("refuses a card without blocks", () => {
  expect(() => blocksInCard("<p>hello</p>")).toThrow("no review blocks");
});

test("strikes out a value where it used to be", () => {
  const card = renderBlocks([block("send", ["a", "new", "c"])], [block("send", ["a", "old", "c", "last"])]);
  const marks = Array.from(card.matchAll(/<(s|ins|span) class="names">([^<]+)/g), ([, tag, text]) => `${tag} ${text}`);
  expect(marks).toEqual(["span a", "s old", "ins new", "span c", "s last"]);
});

test("reads names as sentences", () => {
  expect(nameSentence("everyGrantHasAHolder")).toBe("Every grant has a holder");
  expect(nameSentence("Cache.evictCount_le", { le: "at most" })).toBe("Cache evict count at most");
});
