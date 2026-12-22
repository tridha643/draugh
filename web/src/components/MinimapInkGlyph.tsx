import type { ReactElement } from "react";
import type { MinimapInk } from "../engine/minimap";

export function MinimapInkGlyph({ ink }: { readonly ink: MinimapInk }): ReactElement {
  if (ink.kind === "segment") return <line className="minimap__ink" x1={ink.x1} y1={ink.y1} x2={ink.x2} y2={ink.y2} />;
  if (ink.kind === "path") return <polyline className="minimap__ink" points={ink.points} />;
  if (ink.kind === "ellipse") return <ellipse className="minimap__ink" cx={ink.cx} cy={ink.cy} rx={Math.max(0.75, ink.rx)} ry={Math.max(0.75, ink.ry)} />;
  return <rect className="minimap__ink" x={ink.x} y={ink.y} width={Math.max(1.5, ink.w)} height={Math.max(1.5, ink.h)} rx={1} />;
}
