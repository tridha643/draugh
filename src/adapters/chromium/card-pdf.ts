import { chromium, type Page } from "playwright";
import type { Palette } from "../../domain/board.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import type { CardDetailView } from "../../domain/views.ts";
import { BadRequestError, UnavailableError } from "../../ports/errors.ts";
import { ASSET_ORIGIN, cardMarkup } from "./mark-crop.ts";
import { EMPTY_ORIGINS, installCaptureRouteGuard } from "./page-renderer.ts";

const PRINT_TIMEOUT_MS = 20_000;
const MAX_ASSET_REQUESTS = 12;

const printDocument = async (cards: ReadonlyArray<CardDetailView>, palette: Palette) => {
  // why: only the sheet marker flows. A tall Card must never push the next iframe onto an extra page.
  const styles = [
    "body{margin:0}section{position:relative;height:1px;break-after:page}iframe{position:absolute;border:0}",
  ];
  const pages: string[] = [];
  for (const card of cards) {
    const name = `sheet${pages.length}`;
    const width = Math.ceil(card.frame.w);
    const height = Math.ceil(card.frame.h);
    const markup = await cardMarkup(card, palette);
    styles.push(`@page ${name}{size:${width}px ${height}px;margin:0}`);
    pages.push(
      `<section style="page:${name}"><iframe sandbox="allow-scripts" width="${width}" height="${height}" srcdoc="${escapeHtml(markup)}"></iframe></section>`,
    );
  }
  const policy = `default-src 'none'; frame-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src ${ASSET_ORIGIN} data: blob:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${styles.join("")}</style>${pages.join("")}`;
};

const checkFrames = async (page: Page, cards: ReadonlyArray<CardDetailView>) => {
  const frames = page.mainFrame().childFrames();
  for (const [index, card] of cards.entries()) {
    const frame = frames[index];
    const supported =
      frame &&
      frame.url() === "about:srcdoc" &&
      !(await frame.locator("iframe,video,audio,object,embed,script[src]").count()) &&
      (await frame.locator("img").evaluateAll(async (images: HTMLImageElement[], imageCard) => {
        if (imageCard && images.length === 0) return false;
        for (const image of images) image.loading = "eager";
        const decoded = await Promise.allSettled(images.map((image) => image.decode()));
        await document.fonts.ready;
        return decoded.every((image) => image.status === "fulfilled");
      }, card.kind === "image"));
    if (!supported)
      throw new BadRequestError({
        message: `Can’t print ${card.id}. Check for missing images, media, embeds or external scripts. Limit the PDF to ${MAX_ASSET_REQUESTS} local images.`,
        issues: [],
      });
  }
};

export const renderCardPdf = async (
  cards: ReadonlyArray<CardDetailView>,
  palette: Palette,
  assetsDir: string,
  launch = chromium.launch.bind(chromium),
): Promise<Buffer> => {
  try {
    const browser = await launch({ headless: true, timeout: PRINT_TIMEOUT_MS });
    using _deadline = setTimeout(() => void browser.close(), PRINT_TIMEOUT_MS);
    try {
      const page = await browser.newPage({ offline: true, serviceWorkers: "block", acceptDownloads: false });
      await installCaptureRouteGuard(page, EMPTY_ORIGINS, assetsDir, async () => undefined);
      let remaining = MAX_ASSET_REQUESTS;
      await page.route("**/*", (route) => {
        if (remaining === 0) return route.abort();
        remaining--;
        return route.fallback();
      });
      await page.emulateMedia({ media: "screen", reducedMotion: "reduce" });
      await page.setContent(await printDocument(cards, palette));
      await checkFrames(page, cards);
      return await page.pdf({ preferCSSPageSize: true, printBackground: true });
    } finally {
      await browser.close();
    }
  } catch (error) {
    if (error instanceof BadRequestError) throw error;
    throw new UnavailableError({
      message: "Couldn’t render the PDF. Try fewer Cards or retry shortly.",
      retryAfterSeconds: 10,
    });
  }
};
