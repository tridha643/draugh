// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Reservation } from "../engine/reservations";
import { DeskClient } from "../engine/server-sync/deskClient";
import { toReservations } from "../engine/server-sync/reservationDecode";
import { useReservations } from "./useReservations";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");
let root: Root;
let answers: unknown[];
let seen: readonly Reservation[];
const client = new DeskClient();

const reservation = (minutes: number) => ({
  target: { kind: "card", id: "a" },
  instance: "codex@vps-1",
  expiresAt: new Date(NOW + minutes * 60_000).toISOString(),
  wantedBy: null,
});

function Probe({ rev }: { readonly rev: number }) {
  seen = useReservations(client, rev);
  return null;
}

const render = async (rev: number): Promise<void> => {
  flushSync(() => root.render(createElement(Probe, { rev })));
  await vi.advanceTimersByTimeAsync(0);
};
const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  // why: React renders a change from a timer in a task of its own.
  await vi.advanceTimersByTimeAsync(0);
};
const names = (): string[] => seen.map((item) => item.instance);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  answers = [];
  vi.spyOn(client, "reservations").mockImplementation(async () => toReservations(answers.shift()));
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("reads nothing until the Board loads, then drops a reservation when it ends", async () => {
  answers = [{ reservations: [reservation(10)] }, { reservations: [] }];
  await render(0);
  expect(client.reservations).not.toHaveBeenCalled();
  await render(1);
  expect(names()).toEqual(["codex@vps-1"]);
  await wait(10 * 60_000 - 1);
  expect(names()).toEqual(["codex@vps-1"]);
  await wait(1);
  expect(names()).toEqual([]);
  await wait(3_600_000);
  expect(client.reservations).toHaveBeenCalledTimes(2);
});

it("keeps what it shows after a failed read and doesn't hammer a server whose clock is behind", async () => {
  answers = [{ reservations: [reservation(-1)] }, { reservations: [reservation(-1)] }, null];
  await render(1);
  await wait(4999);
  expect(client.reservations).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(client.reservations).toHaveBeenCalledTimes(2);
  await render(2);
  expect(names()).toEqual(["codex@vps-1"]);
});

it("skips malformed reservations", () => {
  expect(toReservations({ reservations: [null, { target: {} }, reservation(1)] })).toEqual([
    { ...reservation(1), note: undefined, wantedBy: undefined },
  ]);
});
