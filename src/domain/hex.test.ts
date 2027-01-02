import { Schema } from "effect";
import { expect, it } from "vitest";
import { completeSheet, HexRequest, uniqueHexBoard, withoutUnread } from "./hex.ts";

it("checks both ends of a PNG and the WebP container size and type", () => {
  const png = Buffer.from("89504e470d0a1a0a" + "00".repeat(25) + "0000000049454e44ae426082", "hex");
  const webp = Buffer.from("RIFF\x0c\0\0\0WEBPVP8 " + "\0".repeat(4));
  for (const [data, type, offsets] of [
    [png, "image/png", [0, 44]],
    [webp, "image/webp", [0, 4, 8, 12]],
  ] as const) {
    expect(completeSheet(data, type)).toBe(true);
    for (const i of offsets) {
      const damaged = Buffer.from(data);
      damaged[i] = 0;
      expect(completeSheet(damaged, type)).toBe(false);
    }
  }
  expect(completeSheet(Buffer.concat([png.subarray(0, 8), png.subarray(9)]), "image/png")).toBe(false);
  const short = webp.subarray(0, 19);
  short.writeUInt32LE(11, 4);
  expect(completeSheet(short, "image/webp")).toBe(false);
});

it("requires one to 200 notes for a Hex contact sheet", () => {
  const valid = Schema.is(HexRequest);
  const req = {
    id: "a",
    boardName: "Main",
    generation: null,
    transcript: "",
    contentType: "image/webp",
    dataBase64: "",
  };
  for (const n of [0, 1, 200, 201]) expect(valid({ ...req, notes: Array(n).fill("note") })).toBe(n === 1 || n === 200);
});

it("requires an active matching Board even if unread badges obscure a duplicate name", () => {
  const board = { id: "a", name: "Demo", settled: false };
  const other = { id: "b", name: "Other", settled: false };
  expect(uniqueHexBoard([other, board], "a")).toEqual(board);
  expect(uniqueHexBoard([other], "a")).toBeNull();
  expect(uniqueHexBoard([{ ...board, settled: true }], "a")).toBeNull();
  expect(uniqueHexBoard([board, { ...other, name: "(12) Demo" }], "a")).toBeNull();
  const nested = [
    { ...board, name: "(1) Demo" },
    { ...other, name: "(2) (1) Demo" },
  ];
  expect(uniqueHexBoard(nested, "a")).toBeNull();
  expect(uniqueHexBoard(nested, "b")).toBeNull();
  expect(withoutUnread("Review (42) Draft")).toBe("Review (42) Draft");
});
