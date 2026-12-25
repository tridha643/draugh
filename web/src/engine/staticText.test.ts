import { expect, it } from "vitest";
import { staticTextTarget } from "./staticText";

const pick = { tag: "p", selector: "body > p", textSnippet: "Plans", outerHtmlSnippet: "<p>Plans</p>" };

it("keeps the original tags, entity spelling for undo, and everything outside the selected text", () => {
  const original = "<P title='Plans' > A&#38;B\n  Plans </P>";
  const source = "<!doctype html><html><body><!-- Plans -->" + original + "<b>Next</b></body></html>";
  const target = staticTextTarget(source, {
    ...pick, textSnippet: "A&B Plans", outerHtmlSnippet: '<p title="Plans"> A&amp;B\n  Plans </p>',
  })!;
  expect(target.text).toBe(" A&B\n  Plans ");
  const patch = target.replace(`</P><img onerror="oops"> & '$&'`)!;
  expect(patch).toEqual({
    oldText: original, newText: "<P title='Plans' >&lt;/P&gt;&lt;img onerror=&quot;oops&quot;&gt; &amp; &#39;$&amp;&#39;</P>",
  });
  expect(source.replace(patch.oldText, () => patch.newText).replace(patch.newText, () => patch.oldText)).toBe(source);
});

it.each([
  "<p>Plans</p><i> Plans </i>",
  "<p>Plans</p><!-- <p>Plans</p> -->",
  "<p><b>Plans</b></p>",
  "<p>Plans</p><script>draw()</script>",
  "<template><p>Plans</p></template>",
  "<div onload='draw()'><p>Plans</p></div>",
  "<p>Plans",
  "<p>New plans</p>",
  "<p class='other'>Plans</p>",
  "<!-- <p>Plans</p> -->",
  '<div title="<p>Plans</p>"></div>',
  "<style>p:before {content:'Plans'}</style><p></p>",
])("refuses generated, ambiguous, malformed or mismatched text in %s", (source) => {
  expect(staticTextTarget(source, pick)).toBeNull();
});

it("requires a complete pick and a reversible replacement", () => {
  const source = "<p>Plans</p><p>Next</p>";
  expect(staticTextTarget(source, { ...pick, tag: "div" })).toBeNull();
  const long = "x".repeat(240);
  const html = `<p>${long}</p>`;
  expect(staticTextTarget(html, { ...pick, textSnippet: long, outerHtmlSnippet: html })).toBeNull();
  const target = staticTextTarget(source, pick)!;
  for (const draft of ["Plans", "Next", " \t", "\0"]) expect(target.replace(draft)).toBeNull();
});
