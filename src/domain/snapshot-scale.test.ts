import { expect, it } from "vitest";
import { snapshotScaleFor } from "./snapshot-scale.ts";

it("picks the smallest snapshot that still has a pixel for every screen pixel", () => {
  expect([0.2, 0.1 * 3, 0.36, 0.5 * 1.01, 0.9, 1.35, 2, 3].map(snapshotScaleFor)).toEqual([
    0.3, 0.3, 0.5, 0.5, 1, 2, 2, 2,
  ]);
});
