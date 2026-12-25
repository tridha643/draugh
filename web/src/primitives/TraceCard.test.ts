import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TraceStep } from "../engine/trace";
import { TraceStepRow } from "./TraceCard";

const kindText = (step: Partial<TraceStep>): string | undefined => {
  const html = renderToStaticMarkup(createElement(TraceStepRow, { index: 0, step: { kind: "tool", title: "pnpm check", ...step }, open: false, interactive: true, onToggle: () => {} }));
  return /trace-step__kind">([^<]*)</.exec(html)?.[1];
};

describe("TraceStepRow", () => {
  it("names a finished step by its kind", () => {
    expect(kindText({ status: "ok" })).toBe("Tool");
    expect(kindText({})).toBe("Tool");
  });
});
