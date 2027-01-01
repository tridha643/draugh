// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { normalizeBoard } from "../engine/server-sync/boardDecode";
import { PdfDialog } from "./PdfDialog";

const { cards } = normalizeBoard({
  cards: [
    { id: "a", title: "One", rev: 2, baseVersion: "hash-a" },
    { id: "b", title: "Two", rev: 7, baseVersion: "hash-b" },
  ],
}).board;
const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;
function open(pages = cards) {
  document.body.append(host);
  root = createRoot(host);
  const closed = Promise.withResolvers<void>();
  const onClose = vi.fn(() => closed.resolve());
  const selection = { boardId: "side", palette: "night" as const, cards: pages };
  flushSync(() => root.render(createElement(PdfDialog, { selection, onClose })));
  return { onClose, closed: closed.promise };
}

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const download = () => host.querySelector<HTMLButtonElement>(".account-primary")!;

it("downloads the displayed revisions in the chosen order and sends no Board content", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response("%PDF", { headers: { "content-type": "application/pdf" } }));
  vi.stubGlobal("fetch", fetch);
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
  const { onClose, closed } = open();
  expect(host.textContent).toContain("Board annotations, marks and notes are excluded");
  expect(host.textContent).toContain("Onev2");
  flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Move Two up"]')!.click());
  expect(host.querySelector("li")?.textContent).toBe("Twov7");
  flushSync(() => download().click());
  expect(download().disabled).toBe(true);
  await closed;
  expect(onClose).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]![0]).toBe("/v1/cards/pdf?board=side");
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({
    palette: "night", cards: [{ id: "b", rev: 7, baseVersion: "hash-b" }, { id: "a", rev: 2, baseVersion: "hash-a" }],
  });
  expect(downloads).toEqual(["side.pdf"]);
});

it("keeps the order and shows the server error when a revision changed", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { message: "Card b changed." } }, { status: 409 }));
  const { onClose } = open();
  flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Move One down"]')!.click());
  download().click();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe("Card b changed."));
  expect(host.querySelector("li")?.textContent).toBe("Twov7");
  expect(download().disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

it("blocks unsupported Cards before submitting", () => {
  open([{ ...cards[0]!, kind: "shader" }]);
  expect(download().disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("shaders");
});
