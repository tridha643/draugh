// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import { toReservations } from "../engine/server-sync/reservationDecode";
import { useReservations } from "./useReservations";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");
let root: Root;
let answers: unknown[];
let held: ReturnType<typeof useReservations>;
const client = new DeskClient();

const reservation = (minutes: number) => ({
  target: { kind: "card", id: "a" },
  instance: "codex@vps-1",
  since: "2026-01-01T00:00:00.000Z",
  expiresAt: new Date(NOW + minutes * 60_000).toISOString(),
  wantedBy: null,
});

function Probe({ rev }: { readonly rev: number }) {
  held = useReservations(client, rev);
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
const names = (): string[] => held.reservations.map((item) => item.instance);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  answers = [];
  vi.spyOn(client.reservations, "list").mockImplementation(async () => toReservations(answers.shift()));
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reads nothing until the Board loads, then drops a reservation when it ends", async () => {
  answers = [{ reservations: [reservation(0.4)] }, { reservations: [] }];
  await render(0);
  expect(client.reservations.list).not.toHaveBeenCalled();
  await render(1);
  expect(names()).toEqual(["codex@vps-1"]);
  await wait(24_000 - 1);
  expect(names()).toEqual(["codex@vps-1"]);
  await wait(1);
  expect(names()).toEqual([]);
});

it("finds a claim that sent no event, and tries again after a failed read", async () => {
  answers = [{ reservations: [] }, null, { reservations: [reservation(60)] }, { reservations: [] }];
  await render(1);
  await wait(30_000);
  expect(names()).toEqual([]);
  await wait(29_999);
  expect(names()).toEqual([]);
  await wait(1);
  expect(names()).toEqual(["codex@vps-1"]);
  await wait(30_000);
  expect(names()).toEqual([]);
});

it("stops asking a server that has no reservations", async () => {
  answers = [{ reservations: null }];
  await render(1);
  await wait(3_600_000);
  expect(client.reservations.list).toHaveBeenCalledTimes(1);
});

it("rests while the page is hidden and reads again once it is shown", async () => {
  answers = [{ reservations: [] }, { reservations: [reservation(60)] }];
  await render(1);
  const setHidden = async (isHidden: boolean): Promise<void> => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(isHidden);
    document.dispatchEvent(new Event("visibilitychange"));
    await wait(0);
  };
  await setHidden(true);
  await wait(3_600_000);
  expect(client.reservations.list).toHaveBeenCalledTimes(1);
  await setHidden(false);
  expect(names()).toEqual(["codex@vps-1"]);
});

it("releases only the reservation it shows, then reads again and reports a refusal", async () => {
  const shown = reservation(60);
  answers = [{ reservations: [shown] }, { reservations: [{ ...shown, instance: "claude@mac" }] }];
  const post = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ cards: [], seq: 1 }));
  vi.stubGlobal("fetch", post);
  await client.loadBoard();
  post.mockClear();
  post.mockImplementation(async () => new Response("{}", { status: 409 }));
  await render(1);
  const released = held.releaseReservation(held.reservations[0]!);
  await wait(0);
  expect(await released).toBe(false);
  await wait(0);
  expect(JSON.parse(String(post.mock.calls[0]?.[1]?.body))).toEqual({
    action: "release", target: shown.target, holder: { instance: shown.instance, since: shown.since },
  });
  expect(names()).toEqual(["claude@mac"]);
  post.mockImplementation(async () => Response.json({ held: false, reservation: null }));
  const again = held.releaseReservation(held.reservations[0]!);
  await wait(0);
  expect(await again).toBe(true);
});

it("keeps what it shows after a failed read and doesn't hammer a server whose clock is behind", async () => {
  answers = [{ reservations: [reservation(-1)] }, { reservations: [reservation(-1)] }, null];
  await render(1);
  await wait(4999);
  expect(client.reservations.list).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(client.reservations.list).toHaveBeenCalledTimes(2);
  await render(2);
  expect(names()).toEqual(["codex@vps-1"]);
});

it("skips malformed reservations", () => {
  expect(toReservations({ reservations: [null, { target: {} }, reservation(1)] })).toEqual([
    { ...reservation(1), note: undefined, wantedBy: undefined },
  ]);
});
