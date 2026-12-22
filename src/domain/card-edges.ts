import { Schema } from "effect";
import { STROKE_STYLES } from "./geo.ts";
import { HEX_COLOR_RE, LINE_ROUTINGS } from "./board-values.ts";
import { CardId } from "./board-ids.ts";

export const EDGE_STYLES = STROKE_STYLES;

export const HexColor = Schema.String.pipe(Schema.check(Schema.isPattern(HEX_COLOR_RE)));

export const Edge = Schema.Struct({
  from: CardId,
  to: CardId,
  style: Schema.optionalKey(Schema.Literals(EDGE_STYLES)),
  routing: Schema.optionalKey(Schema.Literals(LINE_ROUTINGS)),
  color: Schema.optionalKey(HexColor),
  bend: Schema.optionalKey(Schema.Struct({ dx: Schema.Finite, dy: Schema.Finite })),
});
export type Edge = typeof Edge.Type;

const EDGE_LOOK_KEYS = ["style", "routing", "color", "bend"] as const;

export type EdgeChange = Omit<Edge, "bend"> & { readonly bend?: Edge["bend"] | null };

const withoutNullBend = ({ bend, ...rest }: EdgeChange): Edge =>
  bend === null || bend === undefined ? rest : { ...rest, bend };

const sameEndpoints = (a: Pick<Edge, "from" | "to">, b: Pick<Edge, "from" | "to">): boolean =>
  a.from === b.from && a.to === b.to;
const sameLook = (a: Edge, b: Edge): boolean =>
  EDGE_LOOK_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

export const toggledEdges = (
  edges: ReadonlyArray<Edge>,
  edge: EdgeChange,
  connect: boolean,
): ReadonlyArray<Edge> | null => {
  const current = edges.find((e) => sameEndpoints(e, edge));
  if (!connect) return current === undefined ? null : edges.filter((e) => e !== current);
  if (current === undefined) return [...edges, withoutNullBend(edge)];
  const merged = withoutNullBend({ ...current, ...edge });
  return sameLook(current, merged) ? null : edges.map((e) => (e === current ? merged : e));
};

export const replaceIncomingEdges = (
  edges: ReadonlyArray<Edge>,
  id: CardId,
  next: ReadonlyArray<Edge> | undefined,
): ReadonlyArray<Edge> => {
  if (next === undefined) return edges;
  const out = edges.filter((e) => e.to !== id);
  for (const edge of next) {
    const at = out.findIndex((e) => sameEndpoints(e, edge));
    if (at === -1) out.push(edge);
    else out[at] = edge;
  }
  return out;
};

interface TreeEdgeViolation {
  readonly message: string;
  readonly issue: { readonly path: string; readonly message: string };
}

const addParent = (parents: Map<CardId, CardId[]>, from: CardId, to: CardId): void => {
  const list = parents.get(to);
  if (list === undefined) parents.set(to, [from]);
  else list.push(from);
};

const hasAncestor = (parents: ReadonlyMap<CardId, ReadonlyArray<CardId>>, start: CardId, target: CardId): boolean => {
  const stack: CardId[] = [start];
  const seen = new Set<CardId>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (cur === undefined || seen.has(cur)) continue;
    seen.add(cur);
    for (const parent of parents.get(cur) ?? []) stack.push(parent);
  }
  return false;
};

const checkTreeEdge = (parents: Map<CardId, CardId[]>, edge: Pick<Edge, "from" | "to">): TreeEdgeViolation | null => {
  if (edge.from === edge.to) {
    return { message: "a card cannot connect to itself", issue: { path: "to", message: "must differ from from" } };
  }
  const existing = parents.get(edge.to);
  if (existing !== undefined) {
    if (existing.includes(edge.from)) return null;
    const parent = existing[0] ?? edge.from;
    return {
      message: `lineage edges must form a tree: card ${edge.to} already has parent ${parent}`,
      issue: {
        path: "to",
        message: `card ${edge.to} already has parent ${parent}; disconnect ${parent} -> ${edge.to} first`,
      },
    };
  }
  if (hasAncestor(parents, edge.from, edge.to)) {
    return {
      message: `lineage edges must form a tree: adding ${edge.from} -> ${edge.to} creates a cycle`,
      issue: { path: "to", message: `backlink or cycle detected: ${edge.to} is already an ancestor of ${edge.from}` },
    };
  }
  addParent(parents, edge.from, edge.to);
  return null;
};

export const validateTreeEdgeAdditions = (
  base: ReadonlyArray<Pick<Edge, "from" | "to">>,
  added: ReadonlyArray<Pick<Edge, "from" | "to">>,
): TreeEdgeViolation | null => {
  const parents = new Map<CardId, CardId[]>();
  for (const e of base) addParent(parents, e.from, e.to);
  for (const e of added) {
    const violation = checkTreeEdge(parents, e);
    if (violation !== null) return violation;
  }
  return null;
};
