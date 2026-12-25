// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiveImageStage } from "../components/DiveImageStage";
import type { Card } from "../types";
import { ImageCard, useImageContent } from "./ImageCard";

const CARD: Card = { id: "shot", kind: "image", title: "Shot", rev: 1, order: 0, frame: { x: 0, y: 0, w: 400, h: 300 } };

const Dive = () => createElement(DiveImageStage, { card: CARD, image: useImageContent(CARD), imgRef: createRef<HTMLImageElement>(), onLayout: () => undefined });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (reply: () => Promise<Response>): Promise<void> => {
  vi.stubGlobal("fetch", reply);
  return act(async () => root.render([createElement(ImageCard, { key: "card", card: CARD, rank: 0, selected: false }), createElement(Dive, { key: "dive" })]));
};

const messages = (selector: string): (string | null)[] => [...host.querySelectorAll(selector)].map((el) => el.textContent);

it.each<[string, () => Promise<Response>]>([
  ["the server refuses", async () => new Response("no", { status: 500 })],
  ["the network drops", async () => Promise.reject(new TypeError("offline"))],
  ["the Card has no content", async () => Response.json({})],
  ["the content is not an image", async () => Response.json({ content: "{}" })],
])("says an image could not load when %s, on the Board and in Deep Dive", async (_case, reply) => {
  await show(reply);
  await act(() => vi.runAllTimersAsync());
  expect(messages(".image-card__missing")).toEqual(["Couldn’t load this image.", "Couldn’t load this image."]);
  expect(messages(".image-pending")).toEqual([]);
});

it("says it is loading until the request settles", async () => {
  await show(() => new Promise(() => undefined));
  expect(messages(".image-pending")).toEqual(["Loading image…", "Loading Shot…"]);
  expect(messages(".image-card__missing")).toEqual([]);
});

it("shows the image once its content arrives", async () => {
  await show(async () => Response.json({ content: JSON.stringify({ url: "/a/shot.png" }) }));
  expect([...host.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual(["/a/shot.png", "/a/shot.png"]);
});

it("asks for a picture that fails to load again, a few times, and shows it if one comes back", async () => {
  await show(async () => Response.json({ content: JSON.stringify({ url: "/a/shot.png", caption: "A shot" }) }));
  const pictures = () => [...host.querySelectorAll("img")];
  const failAll = () => act(async () => pictures().forEach((img) => img.dispatchEvent(new Event("error"))));
  for (let i = 0; i < 3; i++) {
    const before = pictures();
    expect(before).toHaveLength(2);
    await failAll();
    expect(pictures()).toEqual([]);
    expect(messages(".image-pending")).toEqual(["Loading image…", "Loading Shot…"]);
    await act(() => vi.runAllTimersAsync());
    expect(pictures()).not.toContain(before[0]);
  }
  await failAll();
  await act(() => vi.runAllTimersAsync());
  expect(pictures()).toEqual([]);
  expect(messages(".image-pending")).toEqual([]);
  expect(messages(".image-card__missing")).toEqual(Array(2).fill("Image unavailable — the asset may have been removed."));
  expect(messages(".dive-image__open")).toEqual([]);
  expect(messages(".dive-image__caption")).toEqual(["A shot"]);
});

it("centers the loading text in the same box as the picture", async () => {
  await show(() => new Promise(() => undefined));
  expect(host.querySelectorAll(".image-card__frame > .image-pending, .dive-image__frame > .image-pending")).toHaveLength(2);
});
