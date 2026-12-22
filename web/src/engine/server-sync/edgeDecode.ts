import { HEX_COLOR_RE, LINE_ROUTINGS, type LineRouting } from "../../../../src/domain/board-values";
import { STROKE_STYLES } from "../../../../src/domain/geo";
import { edgeId } from "../edgeGeometry";
import { isObj } from "../loose";
import { isFiniteNumber, readString } from "./wireFields";
import type { ArrowStyle, Edge } from "../../types";

export function edgeWire(edge: Edge): Record<string, unknown> {
  const wire: Record<string, unknown> = { from: edge.from, to: edge.to };
  if (edge.style) wire.style = edge.style;
  if (edge.routing) wire.routing = edge.routing;
  if (edge.color) wire.color = edge.color;
  if (edge.bend) {
    wire.bend = {
      dx: Math.round(edge.bend.x * 100) / 100,
      dy: Math.round(edge.bend.y * 100) / 100,
    };
  }
  return wire;
}

function edgeLook(
  rawEdge: Record<string, unknown>,
): Pick<Edge, "style" | "routing" | "color" | "bend"> {
  const rawBend = isObj(rawEdge.bend) ? rawEdge.bend : null;
  return {
    ...(STROKE_STYLES.includes(rawEdge.style as ArrowStyle)
      ? { style: rawEdge.style as ArrowStyle }
      : {}),
    ...(LINE_ROUTINGS.includes(rawEdge.routing as LineRouting)
      ? { routing: rawEdge.routing as LineRouting }
      : {}),
    ...(typeof rawEdge.color === "string" && HEX_COLOR_RE.test(rawEdge.color)
      ? { color: rawEdge.color }
      : {}),
    ...(rawBend && isFiniteNumber(rawBend.dx) && isFiniteNumber(rawBend.dy)
      ? { bend: { x: rawBend.dx, y: rawBend.dy } }
      : {}),
  };
}

export function decodeEdges(rawEdges: readonly unknown[]): Edge[] {
  return rawEdges
    .filter(isObj)
    .map((rawEdge) => {
      const from = readString(rawEdge.from ?? rawEdge.source, "");
      const to = readString(rawEdge.to ?? rawEdge.target, "");
      return { id: readString(rawEdge.id, edgeId(from, to)), from, to, ...edgeLook(rawEdge) };
    })
    .filter((edge) => edge.from && edge.to);
}
