import { Layer } from "effect";
import { chromium, type Browser } from "playwright";
import { beforeAll, describe, expect, it } from "vitest";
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
import { captureLayoutCrop, trackFailedStyles } from "./inspect-page.ts";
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
    browser = await chromium.launch();
    renderer = createPooledPageRenderer(browser, new Set(), undefined, async () => undefined);
    return () => browser.close();
  });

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
      blockedAssets: ["#sheet", "#blocked"],
      brokenAssets: ["#local"],
      overflow: expect.arrayContaining([
        expect.objectContaining({ element: "html", x: "scroll", excessWidth: 180 }),
        expect.objectContaining({ element: "#scroller", y: "scroll", excessHeight: 60 }),
        expect.objectContaining({ element: "#box", x: "clipped" }),
      ]),
    });
    const full = await renderer.inspect(await layoutJob(card, "night"), { selector: "#item" });
    expect(full.viewport.width).toBe(600);
    expect(full.report).toMatchObject({ visibleRect: { w: 300 }, overflow: [] });
  });

  const inspect = async (content: string, selector = ":root", crop = false) => {
    const job = await layoutJob(
      { ...card, content: `<!doctype html><style>body{padding:0}</style>${content}` },
      "light",
    );
    return renderer.inspect(job, { selector, crop });
  };

  it.each(["absolute", "fixed"])("keeps a %s element visible outside a static overflow box", async (position) => {
    const result = await inspect(
      `<div style="overflow:hidden;width:20px;height:20px">
      <div id="out" style="position:${position};left:100px;top:100px;width:80px;height:40px"></div></div>`,
      "#out",
      true,
    );
    expect(result.crop).toEqual({ x: 100, y: 100, w: 80, h: 40 });
    expect(result.report).toMatchObject({ rect: result.crop, visibleRect: result.crop });
  });

  it.each(["contents", "inline"])("ignores overflow on display %s", async (display) => {
    const result = await inspect(
      `<div style="display:${display};overflow:hidden">
      <div id="child" style="width:100px;height:200px"></div></div>`,
      "#child",
    );
    expect(result.report).toMatchObject({ visibleRect: { w: 100, h: 200 } });
  });

  it("uses the transformed padding box for clipping and cropping", async () => {
    const result = await inspect(
      `<div style="overflow:hidden;transform:scale(2);transform-origin:0 0;border:5px solid;width:110px;height:60px">
      <div id="child" style="width:200px;height:100px"></div></div>`,
      "#child",
      true,
    );
    expect(result.report).toMatchObject({
      rect: { x: 10, y: 10, w: 400, h: 200 },
      visibleRect: { x: 10, y: 10, w: 200, h: 100 },
    });
    expect(result.crop).toEqual({ x: 10, y: 10, w: 200, h: 100 });
  });

  it("classifies native viewport scrolling and body overflow propagated to the viewport", async () => {
    const tall = '<div id="tall" style="width:100px;height:400px"></div>';
    const hidden = "<style>body{height:50px;overflow:hidden}</style>" + tall;
    expect((await inspect(tall)).report).toMatchObject({
      overflow: [{ element: "html", y: "scroll", excessHeight: 80 }],
    });
    expect((await inspect(hidden)).report).toMatchObject({
      overflow: [{ element: "html", y: "clipped", excessHeight: 80 }],
    });
    expect((await inspect(hidden, "#tall", true)).crop).toEqual({ x: 0, y: 0, w: 100, h: 320 });
    const nested = await inspect("<style>html{overflow:auto}</style>" + hidden);
    expect(nested.report).toMatchObject({ overflow: [{ element: "body", y: "clipped", excessHeight: 350 }] });
  });

  it("reads native form properties even when controls have the same names", async () => {
    const names = [
      "id",
      "parentElement",
      "children",
      "localName",
      "scrollWidth",
      "clientWidth",
      "scrollHeight",
      "clientHeight",
      "getBoundingClientRect",
    ];
    const form = `<section id="wrapper"><form style="overflow:hidden;width:120px;height:40px">${names.map((name) => `<input type="hidden" name="${name}">`).join("")}<div style="width:200px;height:60px"></div></form></section>`;
    const result = await inspect(form, "form", true);
    expect(result.report).toMatchObject({
      element: "#wrapper > form:nth-child(1)",
      truncated: false,
      overflow: [{ x: "clipped", y: "clipped", excessWidth: 80, excessHeight: 20 }],
    });
    expect(result.crop).toEqual({ x: 0, y: 0, w: 120, h: 40 });
    expect((await inspect(form, "form div")).report).toMatchObject({
      element: "#wrapper > form:nth-child(1) > div:nth-child(10)",
      visibleRect: { w: 120, h: 40 },
      truncated: false,
    });
  });

  it("separates blocked media, failed source lists and malformed embedded data", async () => {
    const result = await inspect(`<video id="local" src="/a/demo.webm"></video>
      <video id="external"><source src="https://example.invalid/movie.mp4"></video>
      <video id="broken"><source src="data:video/webm;base64,AAAA"></video>
      <video id="empty"></video><img id="bad" src="data:,bad">`);
    expect(result.report).toMatchObject({ blockedAssets: ["#local", "#external"], brokenAssets: ["#broken", "#bad"] });
  });

  it("refuses a missing Card frame or a frame which has navigated away from srcdoc", async () => {
    for (const html of ["<body></body>", "<iframe></iframe>"]) {
      await expect(renderer.inspect({ html, width: 320, height: 240 }, {})).rejects.toThrow("Card frame missing");
    }
    expect(browser.contexts()).toHaveLength(0);
  });

  it("drops a crop if either dimension is zero or the target is offscreen", async () => {
    for (const offset of ["left:610px", "top:330px", "width:0", "height:0"]) {
      const result = await inspect(
        `<div id="outside" style="position:absolute;width:50px;height:50px;${offset}"></div>`,
        "#outside",
        true,
      );
      expect(result.png).toBeUndefined();
      expect(result.cropOmitted).toBe("no visible area");
    }
  });

  it("bounds failed stylesheet URLs without filling the list with unrelated resources", async () => {
    const page = await browser.newPage({ offline: true });
    try {
      await page.route("**/*", (route) => route.abort("blockedbyclient"));
      const failed = trackFailedStyles(page);
      const link = (url: string) => `<link rel="stylesheet" href="${url}">`;
      const exact = "https://example.invalid/".padEnd(2048, "a");
      await page.setContent(`<img src="https://example.invalid/img">${link(exact + "b")}${link(exact)}`);
      expect([...failed]).toEqual([exact]);
      await page.setContent(Array.from({ length: 21 }, (_, i) => link(`https://example.invalid/${i}.css`)).join(""));
      expect(failed.size).toBe(20);
    } finally {
      await page.close();
    }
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

  it("takes a picture once a Card that draws after loading says it is done", async () => {
    const drawsLater = (mark: string) =>
      `<body style="margin:0"><p ${mark}></p><script>setTimeout(() => {
        document.body.style.background = "red";
        document.querySelector("p").removeAttribute("data-draugh-loading");
      }, 400)</script>`;
    const shot = (html: string) => renderer.render({ html, width: 40, height: 40 });
    const nested = (html: string) => `<iframe srcdoc='${html.replaceAll("'", "&#39;")}'></iframe>`;
    const red = await shot(`<body style="background:red">`);
    expect(await shot(drawsLater("data-draugh-loading"))).toEqual(red);
    expect(await shot(drawsLater(""))).not.toEqual(red);
    expect(await shot(nested(drawsLater("data-draugh-loading")))).toEqual(
      await shot(nested(`<body style="margin:0;background:red"><p></p>`)),
    );
  });
});

it("includes the last allowed byte of the PNG and rejects the first byte over budget", async () => {
  const bounds = { x: 4, y: 7, w: 1000, h: 1000 };
  const signal = new AbortController().signal;
  const exact = Buffer.alloc(2 * 1024 * 1024);
  const capture = (png: Buffer) => captureLayoutCrop({ screenshot: async () => png }, bounds, signal);
  expect((await capture(exact)).png).toBe(exact);
  expect(await capture(Buffer.alloc(exact.length + 1))).toEqual({ cropOmitted: "PNG exceeds 2 MiB" });
});
