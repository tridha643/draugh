import { expect, it } from "vitest";
import { clipboardRecords, isTldrCopy } from "./tldrClipboard";

const wrap = (payload: string) => `<div data-tldraw="">${payload}</div>`;
const v3 = (otherCompressed: string) =>
  JSON.stringify({ version: 3, type: "application/tldraw", kind: "content", data: { assets: [], otherCompressed } });

it("accepts lz-string v3 content and legacy compressed envelopes, including UTF-16", () => {
  // Generated with lz-string.compressToBase64.
  const data = "N4IgzgFghgDgpmEAuA2qAlgE2ea8lQgA0IALgJ7w6lwAepxItyATAMwnnIAcADCTABOAexiIkoGvRwARQVADuAAkAYxEsC8G4CjdkAF8dAXR1A==";
  const legacy = "N4IgLgngDgpiBcICGUoBsCWBjJYMHsA7AejDQBMAnJAdxABoQBrDQ8hELIsGQsBkADcYlAM4FCCAEyNyuJAlCiAFihiiEAbVAZ2iFWvgLGkWBx4APfowvSAzIwgIAHAAZGUSvigb4oS/yIACLUNAAEgBjEYYC8G4BRuyAAvgkAuklAA=";
  for (const text of [wrap(v3(data)), v3(data), wrap(legacy)]) {
    expect(isTldrCopy(text)).toBe(true);
    expect(clipboardRecords(text)[1]).toMatchObject({ typeName: "shape", props: { text: "Draw ⌘ 🖊" } });
  }
});

it("rejects malformed copies, unsupported versions and oversized input", () => {
  expect(isTldrCopy("<div data-tldraw-other></div>")).toBe(false);
  expect(isTldrCopy('{"type":"application/tldraw"}')).toBe(false);
  for (const text of [wrap("////"), v3("IY18"), v3("!"), wrap('{"type":"text"}'), v3("a").replace('":3', '":4')])
    expect(() => clipboardRecords(text)).toThrow();
  expect(() => clipboardRecords(wrap("a".repeat(2 ** 21)))).toThrow(/too large/);
});

it("stops a small compressed payload before it can expand past the text limit", () => {
  // Literal 'a', then repeatedly reference the next dictionary slot to grow by one each time.
  let bits = "0001100001";
  for (let code = 4; code < 2055; code++) bits += code.toString(2).split("").reverse().join("");
  const packed = bits.match(/.{6}/g)!.map((word) =>
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[parseInt(word, 2)]).join("");
  expect(() => clipboardRecords(v3(packed))).toThrow(/too large/);
});
