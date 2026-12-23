import { useMemo } from "react";
import { snapshotScaleFor } from "../../../src/domain/snapshot-scale";
import { isSafari } from "../engine/device";
import type { SnapshotView } from "../engine/server-sync/cardUrls";
import { showsPictures } from "../hooks/cardHydration";
import { useZoomedOut, ZOOM_FAR } from "../hooks/screenScale";
import type { CameraController } from "../hooks/useCameraController";
import type { CardSnapshots } from "../primitives/useCardSnapshot";
import type { Card } from "../types";

const SHARP_FROM = 2;

export function useBoardSnapshots(cards: readonly Card[], palette: SnapshotView["palette"], { camera, liveZoom }: CameraController): CardSnapshots | undefined {
  const pictures = showsPictures(cards);
  const zoomedOut = useZoomedOut(liveZoom, camera.z);
  // why: a new scale is a new picture to wait for, so only Safari, which keeps pictures decoded at 4 bytes a pixel, changes it with the zoom.
  const safari = isSafari();
  const far = snapshotScaleFor(Math.min((safari ? camera.z : ZOOM_FAR) * devicePixelRatio, 1));
  const fixed = zoomedOut || !safari;
  const closeUp = camera.z * devicePixelRatio >= SHARP_FROM ? 2 : 1;
  const scale = fixed ? far : closeUp;
  const idleScale = fixed ? far : 0.5;
  return useMemo(
    () => (pictures ? { palette, zoomedOut, scale, idleScale } : undefined),
    [pictures, palette, zoomedOut, scale, idleScale],
  );
}
