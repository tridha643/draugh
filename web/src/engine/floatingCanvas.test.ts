// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { droppedImageUrl, floatCanvas } from "./floatingCanvas";

afterEach(() => vi.unstubAllGlobals());

it("opens the requested board in a floating document and refocuses it on repeat", async () => {
  const body = document.createElement("div");
  const floating = {
    document: { body, createElement: document.createElement.bind(document), querySelector: body.querySelector.bind(body) },
    focus: vi.fn(),
  };
  const pip = { requestWindow: vi.fn(async () => floating), window: null as typeof floating | null };
  vi.stubGlobal("documentPictureInPicture", pip);
  const notify = vi.fn();
  await floatCanvas("sketch", notify);
  expect(pip.requestWindow).toHaveBeenCalledOnce();
  expect(body.querySelector("iframe")?.src).toContain("board=sketch");
  pip.window = floating;
  await floatCanvas("sketch", notify);
  expect(floating.focus).toHaveBeenCalledOnce();
  await floatCanvas("review", notify);
  expect(body.querySelector("iframe")?.src).toContain("board=review");
  expect(notify).not.toHaveBeenCalled();
});

it("extracts image sources without importing scripts or following arbitrary links", () => {
  const drop = new DataTransfer();
  drop.setData("text/uri-list", "https://example.org/page");
  expect(droppedImageUrl(drop)).toBeNull();
  drop.setData("text/html", '<img src="https://images.example.org/example" onload="alert(1)">');
  expect(droppedImageUrl(drop)).toBe("https://images.example.org/example");
  drop.setData("text/html", '<img src="javascript:alert(1)">');
  expect(droppedImageUrl(drop)).toBeNull();
});
