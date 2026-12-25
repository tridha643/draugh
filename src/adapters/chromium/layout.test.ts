import { existsSync } from "node:fs";
import { Layer } from "effect";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agentCaller,
  makeCard,
  makeFakeAuthStore,
  makeFakeBoardStore,
  makeFakeEventBus,
  makeFakeWorkspaceStore,
  runWorkspace,
} from "../../../test/fakes.ts";
import { inspectCardLayoutTool } from "../mcp/layout-tool.ts";
import { CaptureServiceLayer } from "./capture.ts";
import { createPooledPageRenderer, type PageRenderer } from "./page-renderer.ts";
import { layoutJob } from "./mark-crop.ts";

const card = makeCard("responsive", {
  rev: 7,
  frame: { x: 400, y: 800, w: 600, h: 320, zIndex: 0 },
  content: `<!doctype html><html><head><style>
    body{padding:0;font-family:sans-serif}
    #box{width:50vw;height:48px;overflow:hidden;margin:12px}
    #item{width:300px;height:36px;color:var(--desk-accent)}
    #scroller{height:20px;overflow-y:auto}
    #wide{width:500px;height:2px}
  </style></head><body>
    <div id="box"><div id="item">Private Card body</div></div>
    <div id="scroller"><div style="height:80px"></div></div>
    <div id="wide"></div>
    <link id="sheet" rel="stylesheet" href="https://outside.invalid/style.css">
    <img id="local" src="/a/missing.png"><img id="blocked" src="https://outside.invalid/image?token=secret">
    <img id="good" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
    <script>
      document.querySelector("#item").style.fontSize = "19px";
      Element.prototype.getBoundingClientRect = () => ({ width: 9999 });
      document.querySelector = () => null;
    </script>
  </body></html>`,
});

describe("Card layout in Chromium", () => {
  let browser: Browser;
  let renderer: PageRenderer;
  beforeAll(async () => {
    browser = await chromium.launch(existsSync("/usr/bin/google-chrome") ? { channel: "chrome" } : {});
    renderer = createPooledPageRenderer(browser, new Set(), undefined, async () => undefined);
  });
  afterAll(async () => browser.close());

  it("isolates DOM measurements from scripts and crops the visible selector at the requested width", async () => {
    const { workspace } = runWorkspace(
      Layer.mergeAll(
        makeFakeBoardStore({ cards: [card], palette: "light" }).layer,
        makeFakeWorkspaceStore().layer,
        makeFakeAuthStore().layer,
        makeFakeEventBus().layer,
        CaptureServiceLayer({ launch: async () => renderer }),
      ),
    );
    const inspect = (selector: string) =>
      inspectCardLayoutTool.call({ id: card.id, width: 320, crop: true, selector }, workspace, agentCaller);
    const result = await inspect("#item");
    const crop = { x: 12, y: 12, w: 160, h: 36 };
    expect(result.structured).toMatchObject({
      id: card.id,
      rev: 7,
      boardId: "main",
      viewport: { width: 320, height: 320 },
      crop,
      report: {
        element: "#item",
        rect: { ...crop, w: 300 },
        visibleRect: crop,
        styles: { "font-size": "19px", color: "rgb(94, 106, 210)" },
        overflow: expect.arrayContaining([
          { element: "#box", x: "clipped", y: null, excessWidth: 140, excessHeight: 0 },
        ]),
        brokenAssets: [],
        truncated: false,
      },
    });
    expect(result.image?.mimeType).toBe("image/png");
    const png = Buffer.from(result.image!.data, "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([160, 36]);
    expect(result.text).not.toMatch(/Private|secret|png/);
    await expect(inspect("#absent")).rejects.toThrow("revision 7: no matching element");
    await expect(inspect("button[")).rejects.toThrow("revision 7: invalid selector");
    expect(browser.contexts()).toHaveLength(0);
  });

  it("distinguishes horizontal overflow, clipping and intentional scroll, and finds failed images", async () => {
    const result = await renderer.inspect(await layoutJob(card, "night", 320), {});
    expect(result.png).toBeUndefined();
    expect(result.report).toMatchObject({
      brokenAssets: ["#sheet", "#local", "#blocked"],
      overflow: expect.arrayContaining([
        expect.objectContaining({ element: "html", x: "overflow", excessWidth: 180 }),
        expect.objectContaining({ element: "#scroller", y: "scroll", excessHeight: 60 }),
        expect.objectContaining({ element: "#box", x: "clipped" }),
      ]),
    });
    const full = await renderer.inspect(await layoutJob(card, "night"), { selector: "#item" });
    expect(full.viewport.width).toBe(600);
    expect(full.report).toMatchObject({ visibleRect: { w: 300 }, overflow: [] });
  });

  it("rounds the crop outward at fractional pixels and clips to the viewport and vertical scrollport", async () => {
    const job = await layoutJob(
      {
        ...card,
        content: `<!doctype html>
      <div id="scroll" style="position:absolute;left:-2.5px;top:5.5px;overflow:scroll;width:80px;height:20px">
      <div id="child" style="width:40px;height:50px"></div></div>`,
      },
      "night",
    );
    const result = await renderer.inspect(job, { selector: "#child", crop: true });
    expect(result.report).toMatchObject({
      rect: { x: -2.5, y: 5.5, w: 40, h: 50 },
      visibleRect: { x: 0, y: 5.5, w: 37.5, h: 20 },
      overflow: [{ element: "#scroll", x: null, y: "scroll", excessHeight: 30 }],
    });
    expect(result.crop).toEqual({ x: 0, y: 5, w: 38, h: 21 });
  });

  it("keeps the report when the crop is too large for the wire", async () => {
    const noise = makeCard("noise", {
      frame: { ...card.frame, w: 1024, h: 1024 },
      content: `<body style="padding:0"><canvas width="1024" height="1024"></canvas><script>
        const ctx = document.querySelector("canvas").getContext("2d", {alpha:false});
        const row = ctx.createImageData(1024, 1);
        for (let y = 0; y < 1024; y++) {
          crypto.getRandomValues(row.data);
          ctx.putImageData(row, 0, y);
        }
      </script></body>`,
    });
    const result = await renderer.inspect(await layoutJob(noise, "light"), { selector: "canvas", crop: true });
    expect(result.report).toMatchObject({ rect: { w: 1024, h: 1024 } });
    expect(result.png).toBeUndefined();
    expect(result.cropOmitted).toBe("PNG exceeds 2 MiB");
  });

  it("bounds the viewport, issues and crop and omits an empty crop", async () => {
    const many = makeCard("many", {
      frame: { ...card.frame, w: 9000, h: 100 },
      content: `<!doctype html><body style="padding:0"><div id="big" style="height:10px;width:2000px"></div>
      <div hidden id="empty"></div>${'<img src="data:,broken">'.repeat(21)}${'<div style="overflow:clip;height:1px"><div style="height:2px"></div></div>'.repeat(21)}
      ${"<br>".repeat(2000)}</body>`,
    });
    const job = await layoutJob(many, "light");
    const result = await renderer.inspect(job, { crop: true });
    expect(result.viewport).toEqual({ width: 4096, height: 100 });
    expect(result.crop).toEqual({ x: 0, y: 0, w: 1568, h: 100 });
    expect(result.report).toMatchObject({
      truncated: true,
      brokenAssets: expect.arrayContaining(["body > img:nth-child(4)"]),
    });
    expect(result.report).toHaveProperty("brokenAssets.length", 20);
    expect(result.report).toHaveProperty("overflow.length", 20);
    expect(result.report).toMatchObject({
      overflow: expect.arrayContaining([expect.objectContaining({ y: "clipped", excessHeight: 1 })]),
    });
    const empty = await renderer.inspect(job, { selector: "#empty", crop: true });
    expect(empty.png).toBeUndefined();
    expect(empty.cropOmitted).toBe("no visible area");
  });
});
