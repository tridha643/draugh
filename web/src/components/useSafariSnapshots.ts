import { useMemo } from "react";
import { snapshotScaleFor } from "../../../src/domain/snapshot-scale";
import type { SnapshotView } from "../engine/server-sync/cardUrls";
import { useZoomedOut } from "../hooks/screenScale";
import type { CameraController } from "../hooks/useCameraController";
import { isSafari } from "./motion";

interface SafariSnapshots {
  readonly view: SnapshotView | undefined;
  replacesLive(cardId: string): boolean;
}

export function useSafariSnapshots(
  palette: SnapshotView["palette"], { camera, liveZoom }: CameraController, hydratedIds: ReadonlySet<string>, engaged: string | null,
): SafariSnapshots {
  const safari = isSafari();
  const zoomedOut = useZoomedOut(liveZoom, camera.z);
  // why: Safari keeps pictures decoded at 4 bytes a pixel, so ask for what the screen shows and at most 1 pixel per Board unit.
  const scale = zoomedOut ? snapshotScaleFor(Math.min(camera.z * devicePixelRatio, 1)) : 0.5;
  return useMemo(() => ({
    view: safari ? { palette, scale } : undefined,
    replacesLive: (cardId) => safari && cardId !== engaged && (zoomedOut || !hydratedIds.has(cardId)),
  }), [safari, palette, scale, zoomedOut, hydratedIds, engaged]);
}
