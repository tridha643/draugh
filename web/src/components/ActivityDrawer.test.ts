// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardSnapshot } from "../engine/activity";
import { DeskClient } from "../engine/server-sync/deskClient";
import { ActivityDrawer } from "./ActivityDrawer";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const snapshot = (sha: string, message: string, card: string | null): BoardSnapshot => ({
  sha,
  shortSha: sha.slice(0, 7),
  message,
  author: "tri@mac",
  at: "2026-01-01T00:00:00Z",
  isHead: false,
  card,
});

it("names the card on card rows, keeps the hash in a tooltip, and falls back to the id of a deleted card", async () => {
  vi.useFakeTimers();
  const client = new DeskClient();
  vi.spyOn(client, "boardHistory").mockResolvedValue([
    snapshot("aaaaaaa1", "First version", "hero"),
    snapshot("bbbbbbb2", "First version", "gone"),
    snapshot("ccccccc3", "palette peach", null),
  ]);
  const cardTitles = new Map([["hero", "Hold Friday's release"]]);
  await act(async () =>
    root.render(createElement(ActivityDrawer, { client, seq: 1, revision: null, cardTitles, onClose: () => {}, onRestore: async () => {} })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const rows = [...host.querySelectorAll(".activity__item")];
  const card = (row: Element | undefined) => row?.querySelector<HTMLElement>(".activity__card");
  expect([card(rows[0])?.textContent, card(rows[0])?.title]).toEqual(["Hold Friday's release", "aaaaaaa"]);
  expect(rows[0]?.querySelector(".activity__sha")).toBeNull();
  expect(card(rows[1])?.textContent).toBe("gone");
  expect(card(rows[2])).toBeNull();
  expect(rows[2]?.querySelector(".activity__sha")?.textContent).toBe("ccccccc");
});
