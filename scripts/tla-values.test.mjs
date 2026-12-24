import { expect, test } from "vitest";
import { listItems, readableValue, recordFields } from "./tla-values.mjs";

test.each([
  ["[a |-> TRUE, b |-> <<1, FALSE>>]", "{ a: true, b: [1, false] }"],
  ["{Null, Undefined}", "{null, undefined}"],
  ['<<"TRUE <<x>> |-> \\" [", Null>>', '["TRUE <<x>> |-> \\" [", null]'],
  ["ISTRUE", "ISTRUE"],
  ["TRUELY", "TRUELY"],
  ["(1 :> 2)", "(1 :> 2)"],
])("writes %s as %s", (value, readable) => {
  expect(readableValue(value)).toBe(readable);
});

test("splits a record into its own fields only", () => {
  const value =
    '[a |-> [x |-> 1, y |-> 2], b |-> <<3, <<4, 5>>, 6>>, c |-> {7, 8}, d |-> (9 :> 1, 2), e |-> "], f |-> 1"]';
  expect([...recordFields(value)]).toEqual([
    ["a", "[x |-> 1, y |-> 2]"],
    ["b", "<<3, <<4, 5>>, 6>>"],
    ["c", "{7, 8}"],
    ["d", "(9 :> 1, 2)"],
    ["e", '"], f |-> 1"'],
  ]);
  expect([...recordFields('[text |-> "a |-> b"]')]).toEqual([["text", '"a |-> b"']]);
  expect([...recordFields('[a |-> "one\\ntwo\n  three", b |-> 1]')]).toEqual([
    ["a", '"one\\ntwo\n  three"'],
    ["b", "1"],
  ]);
});

test("splits a list into its own items only", () => {
  expect(listItems("<<1, [a |-> 2, b |-> 3], <<4, 5>>>>")).toEqual(["1", "[a |-> 2, b |-> 3]", "<<4, 5>>"]);
  expect(listItems("<<\n1,\n2>>")).toEqual(["1", "2"]);
  expect(listItems("<<>>")).toEqual([]);
});

test("returns nothing for other values", () => {
  for (const value of ["1", '"[a |-> 1]"', "<<[a |-> 1]>>", "{1}", "[]", "[1 -> 2]"])
    expect(recordFields(value)).toBeNull();
  for (const value of ["1", '"<<1>>"', "[a |-> <<1>>]", "<<1>> \\o <<2>> x"]) expect(listItems(value)).toBeNull();
});
