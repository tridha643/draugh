import { expect, test as base, type Locator, type Request } from "playwright/test";

interface FakeCard {
  readonly id: string;
  readonly kind?: string;
  readonly frame: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

const card = (id: string, x: number, y: number, w = 200, h = 150): FakeCard => ({ id, frame: { x, y, w, h } });

class FakeServer {
  seq = 1;
  cards: FakeCard[] = [];

  card(id: string): FakeCard | undefined {
    return this.cards.find((c) => c.id === id);
  }

  reply(request: Request) {
    const { pathname } = new URL(request.url());
    if (pathname === "/auth/me") return { id: "human", kind: "human", scopes: ["read", "write", "edit"] };
    if (pathname === "/v1/workspace")
      return { projects: [{ id: "p", name: "P" }], boards: [{ id: "main", projectId: "p", name: "Main" }] };
    if (pathname === "/v1/cards/trace") {
      const steps = Array.from({ length: 80 }, (_, i) => ({ kind: "tool", title: `step ${i}` }));
      return { content: JSON.stringify({ steps }) };
    }
    if (request.method() === "PATCH") {
      const patch = request.postDataJSON();
      this.cards = this.cards.map((c) =>
        pathname === `/v1/cards/${c.id}/frame` ? { ...c, frame: { ...c.frame, ...patch } } : c,
      );
    }
    const cards = this.cards.map((c) => ({
      title: c.id,
      kind: "md",
      rev: 1,
      ...c,
      frame: { ...c.frame, heightMode: "fixed" },
    }));
    return { seq: this.seq, cards, marks: [], ink: [], frames: [], edges: [] };
  }
}

const test = base.extend<{ server: FakeServer; openBoard: (zoom?: number) => Promise<void> }>({
  server: async ({}, use) => use(new FakeServer()),
  openBoard: async ({ page, server, baseURL }, use) => {
    await page.route(
      (url) => url.origin !== baseURL,
      (route) => route.abort(),
    );
    await page.route(/\/(v1|auth)\//, (route) => route.fulfill({ json: server.reply(route.request()) }));
    await use(async (zoom) => {
      if (zoom) await page.addInitScript((z) => localStorage.setItem("desk.camera", `{"x":0,"y":0,"zoom":${z}}`), zoom);
      await page.goto("/");
      await expect(page.locator(".card").first()).toBeVisible();
    });
  },
});

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${locator} isn't visible`);
  return { ...box, centerX: box.x + box.width / 2, centerY: box.y + box.height / 2 };
}

test("keeps an agent's edits when a Card is dropped over the toolbar", async ({ page, server, openBoard }) => {
  server.cards = [card("dragged", 100, 100), card("moved", 100, 500)];
  await openBoard(1);
  const dragged = await boxOf(page.locator('[data-card-id="dragged"]'));
  const toolbar = await boxOf(page.getByRole("toolbar", { name: "Tools" }));
  await page.mouse.move(dragged.centerX, dragged.centerY);
  await page.mouse.down();
  await page.mouse.move(dragged.centerX + 40, dragged.centerY + 100, { steps: 5 });

  server.seq += 1;
  server.cards = [card("dragged", 100, 100), card("moved", 300, 500), card("added", 700, 100)];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('[data-card-id="added"]')).toBeVisible();

  await page.mouse.move(toolbar.centerX, toolbar.centerY, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => server.card("dragged")?.frame.y).toBeGreaterThan(350);
  expect(server.card("moved")?.frame.x).toBe(300);
});

test("refits the Board when a phone rotates", async ({ page, server, openBoard }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  server.cards = [card("wide", 0, 0, 1000, 500)];
  await openBoard();
  const wide = page.locator('[data-card-id="wide"]');
  await expect.poll(async () => (await boxOf(wide)).centerX).toBeCloseTo(390 / 2, 0);

  await page.setViewportSize({ width: 664, height: 390 });
  await expect.poll(async () => (await boxOf(wide)).centerX).toBeCloseTo(664 / 2, 0);
  const toolbar = await boxOf(page.getByRole("toolbar", { name: "Tools" }));
  const { y, height } = await boxOf(wide);
  expect(y).toBeGreaterThan(0);
  expect(y + height).toBeLessThan(toolbar.y);
});

test("scrolls a zoomed-in Card the same distance both ways", async ({ page, server, openBoard }) => {
  server.cards = [{ ...card("trace", 50, 50), kind: "trace" }];
  await openBoard(2);
  await expect(page.getByText("step 79")).toBeAttached();
  const trace = page.locator('[data-card-id="trace"]');
  await trace.click();
  await expect(trace).toHaveAttribute("data-selected");

  const scroller = trace.locator(".trace-card__scroll");
  // why: a pause between wheel steps drops the part of a pixel that Safari can't store.
  const expectScrollTop = (top: number) =>
    expect.poll(async () => Math.abs((await scroller.evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(1);
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 3);
  await expectScrollTop(30);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -3);
  await expectScrollTop(15);
});
