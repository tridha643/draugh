import type { InkPoint } from "../types";
import type { Loose } from "./loose";
import { optionalString } from "./server-sync/wireFields";
import { looseObjects, looseString, requireNumber } from "./tldrImportFields";

// why: older webviews have no `DataView.getFloat16`.
function float16FromBits(bits: number): number {
  const e = (bits >> 10) & 31;
  const m = bits & 1023;
  return (bits & 32768 ? -1 : 1) * (e === 31 ? NaN : e === 0 ? m * 2 ** -24 : (1024 + m) * 2 ** (e - 25));
}

function unpackPenPoints(view: DataView, delta: boolean, dim: 2 | 3): InkPoint[] {
  const points: InkPoint[] = [];
  const values = [0, 0, 0.5];
  let cursor = 0;
  if (delta && view.byteLength > 0) {
    for (let i = 0; i < dim; i++) values[i] = requireNumber(view.getFloat32(i * 4, true));
    points.push([values[0]!, values[1]!, values[2]!]);
    cursor = dim * 4;
  }
  while (cursor < view.byteLength) {
    for (let i = 0; i < dim; i++) {
      const previous = delta ? values[i]! : 0;
      values[i] = requireNumber(previous + float16FromBits(view.getUint16(cursor, true)));
      cursor += 2;
    }
    points.push([values[0]!, values[1]!, values[2]!]);
  }
  return points;
}

export function strokePoints(segment: Loose): InkPoint[] {
  if (Array.isArray(segment.points))
    return looseObjects(segment.points).map((p) => [requireNumber(p.x), requireNumber(p.y), requireNumber(p.z, 0.5)]);
  const bytes = Uint8Array.from(atob(looseString(segment.path ?? segment.points)), (c) => c.charCodeAt(0));
  const delta = optionalString(segment.path) !== undefined;
  return unpackPenPoints(new DataView(bytes.buffer), delta, segment.dim === 2 ? 2 : 3);
}
