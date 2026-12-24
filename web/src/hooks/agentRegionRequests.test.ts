import { expect, it, vi } from "vitest";
import type { Board, ConnectionStatus } from "../types";
import { requestDiagram, requestWireframe } from "./agentRegionRequests";
import type { CardInsertionOptions } from "./cardInsertionOptions";

async function unsentToasts(status: ConnectionStatus) {
  const showToast = vi.fn();
  const region = { x: 0, y: 0, w: 10, h: 10 };
  const options = {
    client: { postRegionMark: async () => null },
    cameraController: { viewportWorld: () => region },
    stateRef: { current: { status } },
    showToast,
  } as unknown as CardInsertionOptions;
  await requestDiagram(options, "a login flow");
  await requestWireframe(options, { cards: [], ink: [], frames: [], marks: [] } as unknown as Board, region, new Set());
  return showToast.mock.calls.flat();
}

it("tells a denied visitor how to get access when a diagram or wireframe request is not sent", async () => {
  const noAccess = "No access — sign in with an account this server allows";
  expect(await unsentToasts("denied")).toEqual([noAccess, noAccess]);
});

it("still says offline when the server is unreachable", async () => {
  expect(await unsentToasts("offline")).toEqual(["Offline — diagram request not sent", "Offline — wireframe not sent"]);
});
