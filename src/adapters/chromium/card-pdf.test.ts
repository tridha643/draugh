import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type LaunchOptions, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { makeCard } from "../../../test/fakes.ts";
import { mcpCardDetailView } from "../../domain/views.ts";
import { renderCardPdf } from "./card-pdf.ts";

const dir = mkdtempSync(join(tmpdir(), "draugh-pdf-"));
const images = Array.from({ length: 13 }, (_, i) => `<img src="/a/dot${i}.png">`);

beforeAll(() => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  for (const i of images.keys()) writeFileSync(join(dir, `dot${i}.png`), Buffer.from(png, "base64"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const card = (id: string, content: string, width = 400) =>
  mcpCardDetailView(makeCard(id, { content, frame: { x: 0, y: 0, w: width, h: 320, zIndex: 0 } }), { raw: true });

it("prints one searchable page per sandboxed Card, preserving dimensions, order and local images", async () => {
  const first = card(
    "z",
    `<script>
      try { parent.document.body.replaceChildren() }
      catch { document.write('<a href="https://example.org/isolated">Sandboxed</a>') }
    </script><div style="height:4000px">Tall</div>`,
    640,
  );
  const second = card("a", '<a href="https://example.org/next">Second</a>' + images.slice(0, 12).join(""));
  const browser = await chromium.launch({ timeout: 20_000 });
  let settings: LaunchOptions | undefined;
  const start = async (options?: LaunchOptions) => {
    settings = options;
    return browser;
  };
  const opened: Page[] = [];
  browser.on("context", (context) =>
    context.on("page", (page) => {
      vi.spyOn(page, "pdf");
      vi.spyOn(page, "route");
      vi.spyOn(page, "emulateMedia");
      vi.spyOn(page, "setContent");
      opened.push(page);
    }),
  );
  const newPage = vi.spyOn(browser, "newPage");
  const pdf = (await renderCardPdf([first, second], "light", dir, start)).toString("latin1");
  expect(settings).toEqual({ headless: true, timeout: 20000 });
  expect(opened[0]?.pdf).toHaveBeenCalledWith({ preferCSSPageSize: true, printBackground: true });
  expect(opened[0]?.route).toHaveBeenLastCalledWith("**/*", expect.any(Function));
  expect(opened[0]?.emulateMedia).toHaveBeenCalledWith({ media: "screen", reducedMotion: "reduce" });
  expect(opened[0]?.setContent).toHaveBeenCalledWith(expect.stringContaining("default-src 'none'"));
  expect(newPage).toHaveBeenCalledWith({ offline: true, serviceWorkers: "block", acceptDownloads: false });
  expect(browser.isConnected()).toBe(false);
  expect(pdf.startsWith("%PDF-")).toBe(true);
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2);
  expect(pdf.match(/\/MediaBox \[0 0 \d+/g)).toEqual(["/MediaBox [0 0 480", "/MediaBox [0 0 300"]);
  expect(pdf.match(/https:\/\/example.org\/\w+/g)).toEqual([
    "https://example.org/isolated",
    "https://example.org/next",
  ]);
  expect(pdf).toContain("/ToUnicode");
  expect(pdf).toContain("/Subtype /Image");
});

it("decodes lazy Markdown images and offscreen HTML images, and embeds data fonts", async () => {
  const font = readFileSync("web/src/assets/fonts/Excalifont-Regular.woff2").toString("base64");
  const md = { ...card("md", "![x](/a/dot0.png)"), kind: "md" as const };
  const html = card(
    "html",
    `<style>
    @font-face{font-family:LocalTest;src:url(data:font/woff2;base64,${font})}
    p{font-family:LocalTest}
  </style><p>Embedded font</p><div style="height:6000px"></div><img loading="lazy" src="/a/dot1.png">`,
  );
  const pdf = (await renderCardPdf([md, html], "light", dir)).toString("latin1");
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2);
  expect(pdf).toContain("/Subtype /Image");
  expect(pdf).toContain("Excalifont");
});

it.each([
  card("navigated", "<script>location.replace('about:blank')</script>"),
  card("remote", '<img src="https://example.org/unavailable.png">'),
  card("video", "<video controls></video>"),
  card("shadow", '<div id="host"></div><script>host.attachShadow({mode:"open"}).innerHTML="<video></video>"</script>'),
  card("script", '<script src="/app.js"></script>'),
  card("missing", '<img loading="lazy" src="/a/missing.png">'),
  card("excess", images.join("")),
  { ...card("external", '{"url":"https://example.org/external.png"}'), kind: "image" as const },
])("refuses unsupported Card $id", async (unsupported) => {
  await expect(renderCardPdf([unsupported], "light", dir)).rejects.toMatchObject({
    _tag: "BadRequestError",
    message: expect.stringContaining(`Can’t print ${unsupported.id}.`),
  });
});

it("reports renderer failures without exposing internal errors", async () => {
  await expect(
    renderCardPdf([card("ok", "a")], "night", "", async () => {
      throw new Error("private path");
    }),
  ).rejects.toMatchObject({
    _tag: "UnavailableError",
    message: expect.stringContaining("Couldn’t render the PDF"),
  });
});
