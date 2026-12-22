import type { Guide } from "../engine/alignmentGuides";
import type { Camera } from "../engine/camera";
import type { RigItem, RigShape } from "../engine/rigShapes";
import type { Bounds, Point } from "../../../src/domain/geo";

export interface LaserOverlayHandle {
  push(x: number, y: number): void;
}

export interface MinimapHandle {
  syncCamera: (cam: Camera) => void;
}

export interface SelectionOverlayHandle {
  setGuides(guides: readonly Guide[]): void;
  setMarquee(rect: Bounds | null): void;
  setLasso(points: readonly Point[] | null): void;
  setFramePreview(rect: Bounds | null): void;
}

export type RigReadout = { readonly kind: "size"; readonly w: number; readonly h: number } | { readonly kind: "angle"; readonly rad: number };

export interface LiveRigState {
  readonly cards: readonly RigItem[];
  readonly shapes: readonly RigShape[];
  readonly readout: RigReadout | null;
}

export interface RiggingBoxHandle {
  setDragOffset(dx: number, dy: number, active: boolean): void;
  setLive(next: LiveRigState | null): void;
}
