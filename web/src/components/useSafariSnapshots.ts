import { useMemo } from "react";
import { snapshotScaleFor } from "../../../src/domain/snapshot-scale";
import type { SnapshotView } from "../engine/server-sync/cardUrls";
import { useZoomedOut } from "../hooks/screenScale";
import type { CameraController } from "../hooks/useCameraController";
import type { CardSnapshots } from "../primitives/useCardSnapshot";
import { isSafari } from "../engine/device";

const SHARP_FROM = 2;

export function useSafariSnapshots(palette: SnapshotView["palette"], { camera, liveZoom }: CameraController): CardSnapshots | undefined {
  const zoomedOut = useZoomedOut(liveZoom, camera.z);
  const pixelsPerUnit = camera.z * devicePixelRatio;
  // why: Safari keeps a picture decoded at 4 bytes a pixel, so only a Card you are looking at up close gets 2 pixels per unit.
  const closeUp = pixelsPerUnit >= SHARP_FROM ? 2 : 1;
  const far = snapshotScaleFor(Math.min(pixelsPerUnit, 1));
  const scale = zoomedOut ? far : closeUp;
  const idleScale = zoomedOut ? far : 0.5;
  return useMemo(
    () => (isSafari() ? { palette, zoomedOut, scale, idleScale } : undefined),
    [palette, zoomedOut, scale, idleScale],
  );
}
