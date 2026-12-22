import { afterEach, expect, it, vi } from "vitest";
import { DeskClient } from "./deskClient";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("retries a lost submission once with the same key, then starts a new review for edits or another Send", async () => {
  const receipt = { seq: 4, submittedAt: "2026-01-12T00:00:00Z", markIds: ["m1"] };
  const keys: (string | null)[] = [];
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) => {
    expect(url).toBe("/v1/feedback/submit?board=side");
    keys.push(new Headers(request.headers).get("Idempotency-Key"));
    if (keys.length !== 2) throw new Error("connection closed");
    return Response.json(receipt);
  });
  const client = new DeskClient("", "side");
  client.online = true;
  const send = (text: string) => client.submitFeedback({ markIds: ["m1"] }, text);
  expect(await send("first")).toBeNull();
  expect(await send("first")).toEqual({ ...receipt, count: 1 });
  expect(await send("first")).toBeNull();
  expect(await send("changed")).toBeNull();
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(3);
});

it("checks only this Board and never treats an unknown status as a read receipt", async () => {
  const client = new DeskClient("", "side");
  client.online = true;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: "read" }))
    .mockResolvedValueOnce(Response.json({ status: "sent" }));
  vi.stubGlobal("fetch", fetch);
  expect(await client.reviewStatus(5)).toBe("read");
  expect(fetch).toHaveBeenCalledWith(
    "/v1/feedback/status?seq=5&board=side",
    expect.objectContaining({ method: "GET" }),
  );
  expect(await client.reviewStatus(6)).toBeNull();
});
