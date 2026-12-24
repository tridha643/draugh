import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// why: CARD_GUTTER in src/domain/placement.ts sets this gap.
const CARD_GUTTER = 120;

it("caps zoom-scaled Card titles below the gap auto placement leaves", () => {
  const css = readFileSync(new URL("styles.css", import.meta.url), "utf8");
  const caps = [...css.matchAll(/\.card-label \{[^}]*?font[^;]*?min\([^;]*?, (\d+)px\)/g)].map((m) => Number(m[1]));
  const chromePadding = Number(/\.card-chrome \{[^}]*?padding-bottom: (\d+)px/.exec(css)?.[1]);
  const labelPadding = 2;
  expect(caps).toHaveLength(2);
  for (const cap of caps) expect(cap * 1.2 + labelPadding + chromePadding).toBeLessThan(CARD_GUTTER);
});
