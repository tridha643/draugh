export type NodeShape = "rect" | "round" | "diamond" | "ellipse";
export type Direction = "TD" | "LR" | "RL" | "BT";

export interface DiagramNode {
  readonly id: string;
  readonly label: string;
  readonly shape: NodeShape;
}

export interface DiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly arrow: boolean;
}

export interface DiagramGraph {
  readonly direction: Direction;
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
}

export const mermaidCardMarkdown = (source: string): string => `\`\`\`mermaid\n${source.trim()}\n\`\`\`\n`;

const HEADER = /^\s*(?:graph|flowchart)(?:\s+(TD|TB|LR|RL|BT))?\s*$/i;
const IGNORED = /^\s*(?:%%|classDef\b|class\b|style\b|linkStyle\b|click\b|subgraph\b|end\b|direction\b)/i;
const NODE_ID = /^\s*([A-Za-z0-9_](?:\w|-(?=\w))*)/;
const SHAPES: readonly (readonly [string, string, NodeShape])[] = [
  ["((", "))", "ellipse"],
  ["([", "])", "ellipse"],
  ["[[", "]]", "rect"],
  ["{{", "}}", "diamond"],
  ["[(", ")]", "rect"],
  ["[", "]", "rect"],
  ["{", "}", "diamond"],
  ["(", ")", "round"],
  [">", "]", "rect"],
];
const LINK =
  /^\s*(?:(?:--|==|-\.)\s+([^|>\n]+?)\s+(-{2,}>|={2,}>|\.->|-{3,}|={3,}|-\.-)|(-\.+->|-{2,}>|={2,}>|-\.+-|-{3,}|={3,}))\s*(?:\|([^|]*)\|)?/;

const cleanLabel = (raw: string): string =>
  raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/^["'`]|["'`]$/g, "")
    .trim();

interface NodeRef {
  readonly node: DiagramNode;
  readonly explicit: boolean;
  readonly rest: string;
}

function readNode(src: string): NodeRef | null {
  const idMatch = NODE_ID.exec(src);
  if (!idMatch?.[1]) return null;
  const id = idMatch[1];
  const after = src.slice(idMatch[0].length);
  for (const [open, close, shape] of SHAPES) {
    if (!after.startsWith(open)) continue;
    const end = after.indexOf(close, open.length);
    if (end < 0) continue;
    const label = cleanLabel(after.slice(open.length, end)) || id;
    return { node: { id, label, shape }, explicit: true, rest: after.slice(end + close.length) };
  }
  return { node: { id, label: id, shape: "rect" }, explicit: false, rest: after };
}

interface Builder {
  readonly nodes: Map<string, DiagramNode>;
  readonly edges: DiagramEdge[];
}

function addNode(b: Builder, ref: NodeRef): void {
  if (ref.explicit || !b.nodes.has(ref.node.id)) b.nodes.set(ref.node.id, ref.node);
}

function parseStatement(b: Builder, statement: string): boolean {
  let ref = readNode(statement);
  if (!ref) return false;
  addNode(b, ref);
  for (;;) {
    const link = LINK.exec(ref.rest);
    if (!link) return ref.rest.trim() === "";
    const next = readNode(ref.rest.slice(link[0].length));
    if (!next) return false;
    addNode(b, next);
    const token = link[2] ?? link[3] ?? "";
    const label = cleanLabel(link[1] ?? link[4] ?? "");
    b.edges.push({ from: ref.node.id, to: next.node.id, arrow: token.endsWith(">"), ...(label ? { label } : {}) });
    ref = next;
  }
}

const normalizeDirection = (raw: string | undefined): Direction => {
  const d = (raw ?? "TD").toUpperCase();
  return d === "TB" ? "TD" : (d as Direction);
};

export function parseMermaid(src: string, strict = false): DiagramGraph | null {
  const statements = src.split(/\r?\n|;/).filter((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  const header = HEADER.exec(statements[0] ?? "");
  if (!header) return null;
  const b: Builder = { nodes: new Map(), edges: [] };
  for (const statement of statements.slice(1)) {
    if (IGNORED.test(statement)) {
      if (strict) return null;
    } else if (!parseStatement(b, statement) && strict) return null;
  }
  if (b.nodes.size === 0 || (strict && b.edges.some((edge) => edge.from === edge.to))) return null;
  return { direction: normalizeDirection(header[1]), nodes: [...b.nodes.values()], edges: b.edges };
}

const SHORTHAND_ARROW = /\s*(?:-+>|=+>|→)\s*/;

const slug = (label: string): string => label.toLowerCase().replace(/\s+/g, " ").trim();

export function parseArrowShorthand(src: string): DiagramGraph | null {
  const chains = src
    .split(/\r?\n/)
    .map((l) => l.split(SHORTHAND_ARROW).map((p) => p.trim()))
    .filter((parts) => parts.length > 1 && parts.every((p) => p.length > 0));
  if (chains.length === 0) return null;
  const nodes = new Map<string, DiagramNode>();
  const edges: DiagramEdge[] = [];
  for (const parts of chains) {
    parts.forEach((label, i) => {
      const id = slug(label);
      if (!nodes.has(id)) nodes.set(id, { id, label, shape: label.endsWith("?") ? "diamond" : "rect" });
      const prev = parts[i - 1];
      if (prev !== undefined) edges.push({ from: slug(prev), to: id, arrow: true });
    });
  }
  return { direction: "LR", nodes: [...nodes.values()], edges };
}

export function parseDiagram(src: string): DiagramGraph | null {
  return parseMermaid(src) ?? parseArrowShorthand(src);
}
