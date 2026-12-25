import { Predicate, Schema } from "effect";
import type { Page, Request } from "playwright";
import type { Bounds } from "../../domain/geo.ts";
import { type LayoutCapture, type LayoutOptions, LayoutReport } from "../../domain/card-layout.ts";
import { MAX_CARD_BYTES } from "../../domain/limits.ts";
import { type RenderJob, ASSET_ORIGIN, SHOT_SIDE } from "./mark-crop.ts";
import { measureLayout } from "./measure-layout.ts";

const decodeReport = Schema.decodeUnknownSync(
  Schema.Union([LayoutReport, Schema.Literals(["invalid selector", "no matching element"])]),
);

const readLayout = async (page: Page, selector: string, failedStyles: readonly string[], signal: AbortSignal) => {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree", {}, { signal });
  const child = frameTree.childFrames?.find(({ frame }) => frame.url === "about:srcdoc");
  if (!child) throw new Error("Card frame missing");
  // why: Card scripts can replace DOM prototypes in their own world. Pass the selector as data.
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: child.frame.id }, { signal });
  const { result } = await cdp.send(
    "Runtime.callFunctionOn",
    {
      executionContextId,
      functionDeclaration: measureLayout.toString(),
      arguments: [{ value: selector }, { value: failedStyles }, { value: ASSET_ORIGIN }],
      awaitPromise: true,
      returnByValue: true,
    },
    { signal },
  );
  return decodeReport(result.value);
};

// why: Chromium can keep a CSSStyleSheet on a link even after the route guard blocks it.
export const trackFailedStyles = (page: Page) => {
  const urls = new Set<string>();
  const record = (request: Request) => {
    if (request.resourceType() !== "stylesheet" || request.url().length > 2048) return;
    urls.add(request.url());
    if (urls.size === 20) page.off("requestfailed", record);
  };
  page.on("requestfailed", record);
  return urls;
};

export const captureLayoutCrop = async (
  page: Pick<Page, "screenshot">,
  { x, y, w, h }: Bounds,
  signal: AbortSignal,
): Promise<Pick<LayoutCapture, "cropOmitted" | "crop" | "png">> => {
  if (!w || !h) return { cropOmitted: "no visible area" };
  const clip = {
    x: Math.floor(x),
    y: Math.floor(y),
    width: Math.min(SHOT_SIDE, Math.ceil(x + w) - Math.floor(x)),
    height: Math.min(SHOT_SIDE, Math.ceil(y + h) - Math.floor(y)),
  };
  const png = await page.screenshot({ type: "png", scale: "css", clip, signal });
  if (png.byteLength > MAX_CARD_BYTES) return { cropOmitted: "PNG exceeds 2 MiB" };
  return { crop: { x: clip.x, y: clip.y, w: clip.width, h: clip.height }, png };
};

export const inspectPage = async (page: Page, job: RenderJob, options: LayoutOptions): Promise<LayoutCapture> => {
  const signal = AbortSignal.timeout(10_000);
  const viewport = { width: job.width, height: job.height };
  const failedStyles = trackFailedStyles(page);
  await page.setContent(job.html, { waitUntil: "load", signal });
  const report = await readLayout(page, options.selector ?? ":root", [...failedStyles], signal);
  if (!options.crop || Predicate.isString(report)) return { viewport, report };
  return { viewport, report, ...(await captureLayoutCrop(page, report.visibleRect, signal)) };
};
