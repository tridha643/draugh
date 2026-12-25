import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type LaunchOptions, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { makeCard } from "../../../test/fakes.ts";
import { mcpCardDetailView } from "../../domain/views.ts";
import { renderCardPdf } from "./card-pdf.ts";

// why: the CI runner supplies Chrome and local development uses Playwright's installed Chromium.
const launch = (options: LaunchOptions = {}) =>
  chromium.launch(existsSync("/usr/bin/google-chrome") ? { ...options, channel: "chrome" } : options);
const card = (id: string, content: string, width = 400) =>
  mcpCardDetailView(makeCard(id, { content, frame: { x: 0, y: 0, w: width, h: 320, zIndex: 0 } }), { raw: true });

it("prints one searchable page per sandboxed Card, preserving dimensions, order and local images", async () => {
  const dir = mkdtempSync(join(tmpdir(), "draugh-pdf-"));
  try {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const first = card(
      "z",
      `<script>
      try { parent.document.body.replaceChildren() }
      catch { document.write('<a href="https://example.org/isolated">Sandboxed</a>') }
    </script><div style="height:4000px">Tall</div>`,
      640,
    );
    const images = Array.from({ length: 13 }, (_, i) => {
      writeFileSync(join(dir, `dot${i}.png`), Buffer.from(png, "base64"));
      return `<img src="/a/dot${i}.png">`;
    });
    const second = card("a", '<a href="https://example.org/next">Second</a>' + images.slice(0, 12).join(""));
    const browser = await launch();
    let settings: LaunchOptions | undefined;
    const start = async (options?: LaunchOptions) => {
      settings = options;
      return browser;
    };
    const opened: Page[] = [];
    browser.on("context", (context) =>
      context.on("page", (page) => {
        vi.spyOn(page, "pdf");
        vi.spyOn(page, "emulateMedia");
        vi.spyOn(page, "setContent");
        opened.push(page);
      }),
    );
    const newPage = vi.spyOn(browser, "newPage");
    const pdf = (await renderCardPdf([first, second], "light", dir, start)).toString("latin1");
    expect(settings).toEqual({ headless: true, timeout: 20000 });
    expect(opened[0]?.pdf).toHaveBeenCalledWith({ preferCSSPageSize: true, printBackground: true });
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
    await expect(renderCardPdf([card("excess", images.join(""))], "night", dir, launch)).rejects.toMatchObject({
      _tag: "BadRequestError",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("refuses missing images, external dependencies, unsupported media and renderer failures", async () => {
  for (const unsupported of [
    card("bad", '<img src="https://example.org/unavailable.png">'),
    card("bad", "<video controls></video>"),
    card("bad", '<script src="/app.js"></script>'),
    { ...card("bad", '{"url":"https://example.org/external.png"}'), kind: "image" as const },
  ]) {
    await expect(renderCardPdf([unsupported], "light", "", launch)).rejects.toMatchObject({
      _tag: "BadRequestError",
      message: expect.stringContaining("bad"),
    });
  }
  await expect(
    renderCardPdf([card("ok", "a")], "night", "", async () => {
      throw new Error("private path");
    }),
  ).rejects.toMatchObject({
    _tag: "UnavailableError",
    message: expect.stringContaining("Couldn’t render the PDF"),
  });
});
