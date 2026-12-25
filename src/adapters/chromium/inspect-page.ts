import { Predicate, Schema } from "effect";
import type { Page } from "playwright";
import { type LayoutCapture, type LayoutOptions, LayoutReport } from "../../domain/card-layout.ts";
import { MAX_CARD_BYTES } from "../../domain/limits.ts";
import { type RenderJob, SHOT_SIDE } from "./mark-crop.ts";
import { measureLayout } from "./measure-layout.ts";

const decodeReport = Schema.decodeUnknownSync(
  Schema.Union([LayoutReport, Schema.Literals(["invalid selector", "no matching element"])]),
);

const readLayout = async (page: Page, selector: string, failedStyles: readonly string[], signal: AbortSignal) => {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree", {}, { signal });
  const frame = frameTree.childFrames?.[0]?.frame;
  if (frame?.url !== "about:srcdoc") throw new Error("Card frame missing");
  // why: Card scripts can replace DOM prototypes in their own world. Pass the selector as data.
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frame.id }, { signal });
  const { result } = await cdp.send(
    "Runtime.callFunctionOn",
    {
      executionContextId,
      functionDeclaration: measureLayout.toString(),
      arguments: [{ value: selector }, { value: failedStyles }],
      awaitPromise: true,
      returnByValue: true,
    },
    { signal },
  );
  return decodeReport(result.value);
};

export const inspectPage = async (page: Page, job: RenderJob, options: LayoutOptions): Promise<LayoutCapture> => {
  const signal = AbortSignal.timeout(10_000);
  const viewport = { width: job.width, height: job.height };
  // why: Chromium can keep a CSSStyleSheet on a link even after the route guard blocks it.
  const failedStyles: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.resourceType() === "stylesheet" && failedStyles.length < 20 && request.url().length <= 2048) {
      failedStyles.push(request.url());
    }
  });
  await page.setContent(job.html, { waitUntil: "load", signal });
  const report = await readLayout(page, options.selector ?? ":root", failedStyles, signal);
  if (!options.crop || Predicate.isString(report)) return { viewport, report };
  const { x, y, w, h } = report.visibleRect;
  if (!w || !h) return { viewport, report, cropOmitted: "no visible area" };
  const clip = {
    x: Math.floor(x),
    y: Math.floor(y),
    width: Math.min(SHOT_SIDE, Math.ceil(x + w) - Math.floor(x)),
    height: Math.min(SHOT_SIDE, Math.ceil(y + h) - Math.floor(y)),
  };
  const png = await page.screenshot({ type: "png", scale: "css", clip, signal });
  if (png.byteLength > MAX_CARD_BYTES) return { viewport, report, cropOmitted: "PNG exceeds 2 MiB" };
  return { viewport, report, crop: { x: clip.x, y: clip.y, w: clip.width, h: clip.height }, png };
};
