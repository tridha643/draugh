import { describe, expect, it } from "vitest";
import { pastedMermaid } from "./docCards";
import { diagramToInk } from "./diagramInk";
import { layoutDiagram, rankNodes } from "./diagramLayout";
import { mermaidCardMarkdown, parseArrowShorthand, parseDiagram, parseMermaid, type DiagramGraph } from "./mermaid";

const factory = () => {
  let n = 0;
  return { id: () => `s${n++}`, seed: () => 7 };
};

describe("parseMermaid", () => {
  it("parses node shapes, chained edges and both label syntaxes", () => {
    const g = parseMermaid(`flowchart TD
      %% comment
      A[Start] --> B{Ready?}
      B -->|yes| C((Ship))
      B -- no --> D(Rework) --> A
      C --- E([Done])
      classDef hot fill:#f00`);
    expect(g?.direction).toBe("TD");
    expect(g?.nodes).toEqual([
      { id: "A", label: "Start", shape: "rect" },
      { id: "B", label: "Ready?", shape: "diamond" },
      { id: "C", label: "Ship", shape: "ellipse" },
      { id: "D", label: "Rework", shape: "round" },
      { id: "E", label: "Done", shape: "ellipse" },
    ]);
    expect(g?.edges).toEqual([
      { from: "A", to: "B", arrow: true },
      { from: "B", to: "C", arrow: true, label: "yes" },
      { from: "B", to: "D", arrow: true, label: "no" },
      { from: "D", to: "A", arrow: true },
      { from: "C", to: "E", arrow: false },
    ]);
  });

  it("normalizes directions, splits on semicolons and keeps the explicit label of a re-declared node", () => {
    const g = parseMermaid(`graph TB; a --> b; b["Build it"] ==> c`);
    expect(g?.direction).toBe("TD");
    expect(g?.nodes.find((n) => n.id === "b")?.label).toBe("Build it");
    expect(parseMermaid("graph LR\nx-->y")?.direction).toBe("LR");
    expect(parseMermaid("flowchart RL\nx-.->y")?.edges[0]).toEqual({ from: "x", to: "y", arrow: true });
    expect(parseMermaid("graph\nx")?.direction).toBe("TD");
  });

  it("rejects non-flowchart sources", () => {
    expect(parseMermaid("sequenceDiagram\nA->>B: hi")).toBeNull();
    expect(parseMermaid("graph TD\n%% nothing")).toBeNull();
    expect(parseMermaid("")).toBeNull();
  });
});

describe("parseArrowShorthand", () => {
  it("turns arrow chains into an LR graph with shared nodes and decision diamonds", () => {
    const g = parseArrowShorthand("Idea -> Sketch -> Ship?\nSketch → Review");
    expect(g?.direction).toBe("LR");
    expect(g?.nodes.map((n) => [n.label, n.shape])).toEqual([
      ["Idea", "rect"],
      ["Sketch", "rect"],
      ["Ship?", "diamond"],
      ["Review", "rect"],
    ]);
    expect(g?.edges).toHaveLength(3);
  });

  it("returns null for prose", () => {
    expect(parseArrowShorthand("draw me a login flow")).toBeNull();
    expect(parseArrowShorthand("A -> ")).toBeNull();
  });

  it("parseDiagram prefers mermaid, then shorthand", () => {
    expect(parseDiagram("graph LR\nA-->B")?.nodes).toHaveLength(2);
    expect(parseDiagram("A => B")?.edges).toEqual([{ from: "a", to: "b", arrow: true }]);
    expect(parseDiagram("hello")).toBeNull();
  });
});

describe("layout", () => {
  const chain: DiagramGraph = {
    direction: "TD",
    nodes: ["a", "b", "c"].map((id) => ({ id, label: id, shape: "rect" as const })),
    edges: [
      { from: "a", to: "b", arrow: true },
      { from: "b", to: "c", arrow: true },
      { from: "c", to: "a", arrow: true },
    ],
  };

  it("ranks by longest path and survives cycles", () => {
    expect([...rankNodes(chain)]).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
  });

  it("stacks layers top-down for TD and left-to-right for LR", () => {
    const td = layoutDiagram(chain).nodes;
    expect(td[0]!.y).toBeLessThan(td[1]!.y);
    expect(td[0]!.x).toBeCloseTo(td[1]!.x);
    const lr = layoutDiagram({ ...chain, direction: "LR" }).nodes;
    expect(lr[0]!.x).toBeLessThan(lr[1]!.x);
    const rl = layoutDiagram({ ...chain, direction: "RL" }).nodes;
    expect(rl[0]!.x).toBeGreaterThan(rl[1]!.x);
  });

  it("emits rough nodes, labels and clipped arrows centered on the target point", () => {
    const g = parseMermaid("graph TD\nA[One] --> B{Two}\nB -->|ok| C((Three))")!;
    const ink = diagramToInk(g, { x: 1000, y: 500 }, factory());
    expect(ink.filter((s) => s.kind === "rect")).toHaveLength(1);
    expect(ink.filter((s) => s.kind === "diamond")).toHaveLength(1);
    expect(ink.filter((s) => s.kind === "ellipse")).toHaveLength(1);
    expect(ink.filter((s) => s.kind === "arrow")).toHaveLength(2);
    expect(ink.filter((s) => s.kind === "text").map((s) => (s.kind === "text" ? s.text : ""))).toEqual(["One", "Two", "Three"]);
    expect(ink.filter((s) => s.kind === "arrow")[1]).toMatchObject({
      label: "ok", startBinding: { targetId: ink[2]!.id }, endBinding: { targetId: ink[4]!.id },
    });
    const a = ink.find((s) => s.kind === "rect");
    const b = ink.find((s) => s.kind === "diamond");
    const arrow = ink.find((s) => s.kind === "arrow");
    if (a?.kind !== "rect" || b?.kind !== "diamond" || arrow?.kind !== "arrow") throw new Error("missing shapes");
    expect(arrow.y1).toBeGreaterThan(a.y2);
    expect(arrow.y2).toBeLessThan(b.y1 + 2);
    const xs = ink.flatMap((s) => ("x1" in s ? [s.x1, s.x2] : []));
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(1000, -1);
  });

  it("scales the whole diagram", () => {
    const g = parseDiagram("A -> B")!;
    const big = diagramToInk(g, { x: 0, y: 0 }, factory(), 2).find((s) => s.kind === "rect");
    const small = diagramToInk(g, { x: 0, y: 0 }, factory(), 1).find((s) => s.kind === "rect");
    if (big?.kind !== "rect" || small?.kind !== "rect") throw new Error("missing rect");
    expect(big.x2 - big.x1).toBeCloseTo(2 * (small.x2 - small.x1));
  });
});

describe("mermaidCardMarkdown", () => {
  it("wraps trimmed source as a single mermaid fence", () => {
    expect(mermaidCardMarkdown("  sequenceDiagram\n  A->>B: hi \n")).toBe("```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n");
  });
});

it("pastes complete raw or fenced Mermaid and preserves unsupported diagrams for a card", () => {
  const flow = "graph LR; A[Start] --> B{Ready}";
  expect(pastedMermaid(flow)).toBe(flow);
  expect(pastedMermaid("flowchart\nA --> B")).toBe("flowchart\nA --> B");
  expect(pastedMermaid("```mermaid\n" + flow + "\n```")).toBe(flow);
  expect(pastedMermaid("~~~mermaid\n" + flow + "\n~~~")).toBe(flow);
  expect(pastedMermaid("Notes\n```mermaid\n" + flow + "\n```")).toBeNull();
  expect(pastedMermaid("A -> B")).toBeNull();
  for (const source of ["sequenceDiagram\nA->>B: hi", "graph LR; A --> A", "graph LR; A --> B & C", "graph LR; A --> B; style A fill:red"]) {
    expect(pastedMermaid(source)).toBe(source);
    expect(parseMermaid(source, true)).toBeNull();
  }
  const ink = diagramToInk(parseMermaid(flow, true)!, { x: 100, y: 100 }, factory());
  expect(ink[0]?.groupId).toBeTruthy();
  expect(ink[1]?.groupId).toBe(ink[0]?.groupId);
  expect(ink[4]).toMatchObject({
    startBinding: { targetId: ink[0]?.id, anchor: "e" },
    endBinding: { targetId: ink[2]?.id, anchor: "w" },
  });
});
