import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { agentCaller, makeCard, makeFakeBoardStore, makeMark } from "../../../test/fakes.ts";
import type { CanvasShape } from "../../domain/canvas-shapes.ts";
import { MAX_BODY_BYTES } from "../../domain/limits.ts";
import { canvasSvg, canvasShapeSvg } from "./canvas-shot.ts";
import { cardMarkup, markCropJob } from "./mark-crop.ts";
import { installCaptureRouteGuard, type CaptureRoute } from "./page-renderer.ts";
import { makeCaptureService } from "./capture.ts";

const snapshot = (seed: Parameters<typeof makeFakeBoardStore>[0]) =>
  Effect.runPromise(makeFakeBoardStore(seed).shape.snapshot());

const card = makeCard("hero", {
  frame: { x: 110, y: -420, w: 300, h: 200, zIndex: 1 },
  title: "A & B",
  content: "<script>fetch('https://bad.example')</script>",
});
const target = { cardId: card.id, x: 12, y: 34, w: 300, h: 200 };
const note = makeMark("m1", { target, strokes: [], shapes: [] });
const rect = { kind: "rect", id: "r", seed: 2, x1: 40, y1: 10, x2: 10, y2: 30 } as const;

it("draws static board geometry without interpolating card bodies, CSS or unescaped labels", async () => {
  const p = { id: "p", x: 3, y: 5, w: 40, h: 20, color: "#0000ff", author: agentCaller.instance };
  const board = await snapshot({
    cards: [card],
    canvasFrames: [{ id: "f", x: -50, y: -40, w: 800, h: 600, name: "<frame>" }],
    agentPrimitives: [
      { ...p, kind: "frame", text: "API" },
      { ...p, kind: "ellipse" },
      { ...p, kind: "text", text: "Hello" },
      { ...p, kind: "text" },
    ],
    canvasShapes: [
      {
        id: "a",
        kind: "text",
        seed: 2,
        size: 24,
        text: "First\n<script>",
        x: 1,
        y: -10,
        color: "url(https://bad.example)",
      },
      {
        id: "b",
        kind: "stroke",
        seed: 1,
        color: "#aabbcc",
        opacity: 0.4,
        points: [
          [1, 2, 0.3],
          [3, 4, 0.6],
        ],
        size: 5,
      },
    ],
  });
  const svg = canvasSvg(board, { x: -100, y: -500, w: 900, h: 700 });
  expect(svg).toContain('viewBox="-100 -500 900 700"');
  expect(svg).toContain('<marker id="tip"');
  expect(svg).toContain(
    '<g color="var(--desk-soft)" stroke-dasharray="8 5"><rect x="-50" y="-40" width="800" height="600"/>',
  );
  expect(svg).toContain('<text x="-42" y="-19" font-size="16" text-anchor="start"');
  expect(svg).toContain(
    '&lt;frame&gt;</tspan></text></g><g color="var(--desk-accent)"><rect x="110" y="-420" width="300" height="200"/>',
  );
  expect(svg).toContain('<text x="118" y="-399"');
  expect(svg).toContain("A &amp; B</tspan></text></g>");
  expect(svg).toContain('<rect x="3" y="5" width="40" height="20"/>');
  expect(svg).toContain('<text x="23" y="20" font-size="16" text-anchor="middle"');
  expect(svg).toContain(">API</tspan>");
  expect(svg).toContain('<ellipse cx="23" cy="15" rx="20" ry="10"/>');
  expect(svg).toContain('<tspan x="3" dy="0">Hello</tspan>');
  expect(svg).toContain('<tspan x="3" dy="0"></tspan>');
  expect(svg).toContain('<g color="var(--desk-ink)" opacity="1"><text x="1" y="-10" font-size="24"');
  expect(svg).toContain('<tspan x="1" dy="0">First</tspan><tspan x="1" dy="1.25em">&lt;script&gt;</tspan></text></g>');
  expect(svg).toMatch(/<g color="#aabbcc" opacity="0.4"><polyline points="1,2 3,4" stroke-width="5"\/><\/g><\/svg>$/);
  expect(svg).not.toMatch(/<script|bad.example|undefined|NaN/);
});

it("writes a connector's label above its middle and a box's label inside it", () => {
  const at = (shape: Partial<Parameters<typeof canvasShapeSvg>[0]> = {}): string | undefined =>
    /<text x="[^"]+" y="[^"]+"(?=[^>]* text-anchor="middle")/.exec(
      canvasShapeSvg({
        ...rect,
        kind: "arrow",
        x1: 0,
        y1: 100,
        x2: 200,
        y2: 100,
        label: "Go",
        ...shape,
      } as CanvasShape),
    )?.[0];
  expect(at()).toBe('<text x="100" y="89.6"');
  expect(at({ kind: "line", label: "Go\nnow" })).toBe('<text x="100" y="79.2"');
  expect(at({ curve: { x: 100, y: 0 } })).toBe('<text x="100" y="39.6"');
  expect(at({ curve: { x: 100, y: 0 }, routing: "straight" })).toBe('<text x="100" y="89.6"');
  const waypoints = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
  ];
  expect(at({ waypoints })).toBe('<text x="100" y="-10.4"');
  expect(at({ waypoints, curve: { x: 900, y: 900 } })).toBe('<text x="100" y="-10.4"');
  expect(at({ waypoints: [{ x: 0, y: 100 }] })).toBe('<text x="100" y="89.6"');
  expect(at({ x2: 0 })).toBe('<text x="0" y="89.6"');
  expect(at({ kind: "rect", y2: 200 })).toBe('<text x="100" y="155"');
});

it("clears a gap in the line behind a connector's label, and only there", () => {
  const gap = 'stroke="var(--desk-ground)" stroke-width="8" paint-order="stroke">';
  const arrow = { ...rect, kind: "arrow", x1: 0, y1: 0, x2: 0, y2: 200, label: "Go" } as const;
  expect(canvasShapeSvg(arrow)).toContain(`text-anchor="middle" fill="currentColor" ${gap}`);
  expect(canvasShapeSvg({ ...arrow, kind: "rect" })).toContain(
    'text-anchor="middle" fill="currentColor" stroke="none">',
  );
});

it("normalizes reversed corners, rotates outlines, and preserves connector direction", () => {
  expect(canvasShapeSvg({ ...rect, rotation: Math.PI / 2, fill: true, strokeWidth: 4 })).toContain(
    'rotate(90 25 20)" stroke-width="4"><g fill="currentColor"',
  );
  expect(canvasShapeSvg({ ...rect, kind: "diamond", fillStyle: "solid" })).toContain(
    '<g fill="currentColor" fill-opacity=".18"><polygon points="25,10 40,20 25,30 10,20"/></g></g></g>',
  );
  expect(canvasShapeSvg({ ...rect, kind: "triangle", fillStyle: "none", fill: true })).toContain(
    'rotate(0 25 20)" stroke-width="2"><g fill="none" fill-opacity=".18"><polygon points="25,10 40,30 10,30"/>',
  );
  expect(
    canvasShapeSvg({
      ...rect,
      kind: "line",
      waypoints: [
        { x: 3, y: 2 },
        { x: 5, y: 9 },
      ],
    }),
  ).toContain('<path d="M40 10L3 2L5 9L10 30" fill="none"/>');
  const curve = { ...rect, kind: "arrow", curve: { x: 100, y: 50 } } as const;
  expect(canvasShapeSvg(curve)).toContain('<path d="M40 10Q100 50 10 30" fill="none" marker-end="url(#tip)"/>');
  for (const routing of ["straight", "elbow"] as const) {
    expect(canvasShapeSvg({ ...curve, routing, arrowheadEnd: "none" })).toContain(
      '<path d="M40 10L10 30" fill="none"/>',
    );
  }
});

it("fits both axes at 2x or less and maps from the requested origin with one uniform scale", async () => {
  const board = await snapshot({ cards: [card] });
  const capture = await Effect.runPromise(
    makeCaptureService({
      launch: async () => ({
        inspect: async () => {
          throw new Error("unexpected layout inspection");
        },
        render: async (job) => Buffer.from(job.html),
      }),
    }),
  );
  const shot = (w: number, h: number) => Effect.runPromise(capture.renderCanvas(board, { x: -30, y: 21, w, h }));
  const large = await shot(3136, 1001);
  expect(large).toMatchObject({ width: 1568, height: 502, pixelsPerUnit: 0.5 });
  expect(large.png.toString()).toContain("transform:scale(0.25)");
  expect(large.png.toString()).toContain('viewBox="-30 21 3136 1001"');
  expect(await shot(1024, 1568)).toMatchObject({ width: 1024, height: 1568, pixelsPerUnit: 1 });
  expect(await shot(11.4, 0.5)).toMatchObject({ width: 24, height: 2, pixelsPerUnit: 2 });
});

it("uses live bounds for pins and the saved card-local rectangle for a pick after the card moves", async () => {
  const board = await snapshot({ cards: [card], canvasShapes: [rect] });
  const picked = {
    ...target,
    element: {
      selector: "#x",
      tag: "p",
      textSnippet: "pick",
      outerHtmlSnippet: "",
      rect: { x: 42, y: 35, w: 72, h: 16 },
    },
  };
  const job = await markCropJob({ ...note, target: picked }, board);
  expect(job).toMatchObject({ width: 120, height: 64 });
  expect(job.html).toContain("left:-18px;top:-11px;width:300px;height:200px");
  expect(job.html).toContain('viewBox="128 -409 120 64"');
  expect(job.html).toContain('<rect x="152" y="-385" width="72" height="16" fill="none"/>');
  const whole = await markCropJob(note, board);
  expect(whole.html).toContain('viewBox="86 -444 348 248"');
  expect(whole.html).toContain('fill-opacity="0.18"></g>');
  for (const region of [
    { ...target, w: 20 },
    { ...target, h: 20 },
  ]) {
    expect((await markCropJob({ ...note, target: region }, board)).html).toContain('viewBox="-12 10 ');
  }
  for (const mark of [
    makeMark("m2", { target }),
    { ...note, shapes: makeMark("m2").shapes },
    { ...note, strokes: makeMark("m2").strokes },
  ]) {
    expect((await markCropJob(mark, board)).html).toContain('viewBox="-12 10 348 248"');
  }
  const pin = { ...note, target: { ...target, cardId: null, ref: { kind: "shape", id: "r" } } } as const;
  const floor = await markCropJob(pin, board);
  expect(floor.html).toContain('viewBox="-14 -14 78 68"');
  expect(floor.html).toContain('<rect x="10" y="10" width="30" height="20"/>');
  expect(floor.html).not.toContain("<iframe");
});

it("keeps the whole moved pen stroke and its card together at the same scale", async () => {
  const stroke: CanvasShape = {
    id: "s",
    kind: "stroke",
    markId: note.id,
    seed: 0,
    size: 3,
    points: [
      [20, 30, 1],
      [620, 3118, 1],
    ],
    sectionAnchor: { selector: "body", offsetX: 0, offsetY: 0, fallbackDocX: 40, fallbackDocY: 50 },
  };
  const board = await snapshot({
    cards: [card],
    canvasShapes: [rect, stroke, { ...rect, markId: note.id, x1: 140, y1: -380, x2: 153, y2: -350 }],
  });
  const job = await markCropJob(note, board);
  expect(job).toMatchObject({ width: 164, height: 784 });
  expect(job.html).toContain('viewBox="116 -404 658 3146"');
  expect(job.html).toContain('transform="translate(130 -400)"><g color="#f43f5e"');
  expect(job.html).toContain('points="20,30 620,3118" stroke-width="3"/></g></g><g transform="translate(0 0)">');
  expect(job.html).not.toContain("desk-arrow");
});

it("composites the sandbox renderers with their per-kind metadata", async () => {
  const examples = [
    ["md", "# Head\n\n![pic](/a/ok.png)", "https://capture.invalid/a/ok.png"],
    ["code", "const x = 1", "desk-code__num&quot;&gt;23"],
    ["terminal", "ready", "desk-term__title&quot;&gt;Build"],
    ["json", '{"test":true}', "desk-json__tree"],
    ["diff", "--- a/test\n+++ b/test\n@@ -1 +1 @@\n-hi\n+bye", "data-layout=&quot;split&quot;"],
    ["shader", "void main() {}", "desk-shader"],
  ] as const;
  for (const [kind, content, expected] of examples) {
    const rich = makeCard("hero", { kind, content, title: "Build", meta: { lineStart: 23, diffLayout: "split" } });
    const { html } = await markCropJob(note, await snapshot({ cards: [rich] }));
    expect(html).toContain(expected);
  }
});

it("uses only local images and falls back to readable, escaped text", async () => {
  const image = (content: string) => cardMarkup({ ...card, kind: "image", content }, "light");
  expect(await image('{"url":"/a/p.png","alt":"<A>"}')).toContain(
    'src="https://capture.invalid/a/p.png" alt="&lt;A&gt;"',
  );
  expect(await image('{"url":"https://example.org/p.png","alt":"<A>"}')).toContain(">&lt;A&gt;</article>");
  expect(await image("invalid")).toContain(">A &amp; B</article>");
});

it("serves only local raster image requests without hitting any origin or following symlinks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "draugh-crop-"));
  const local = "http://127.0.0.1:4242";
  try {
    for (const file of ["ok.png", "page.txt", "data.json", "x.svg", "video.mp4", "unknown", "large.png"])
      writeFileSync(join(dir, file), "example");
    symlinkSync("ok.png", join(dir, "link.png"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "ok.png"), "example");
    mkdirSync(join(dir, "folder.png"));
    const actions: string[] = [];
    let route: (r: CaptureRoute) => Promise<void> = async () => {
      throw new Error("missing guard");
    };
    await installCaptureRouteGuard(
      {
        route: async (_, handler) => {
          route = handler;
        },
      },
      new Set([local]),
      dir,
    );
    const fire = async (url: string, resourceType = "image") => {
      await route({
        request: () => ({ url: () => url, resourceType: () => resourceType }),
        abort: async (code) => void actions.push(code ?? "abort"),
        continue: async () => void actions.push("network"),
        fulfill: async ({ body, contentType, headers }) =>
          void actions.push(`${contentType}:${body.length}${headers ? JSON.stringify(headers) : ""}`),
      });
      return actions.pop();
    };
    expect(await fire(local + "/a/ok.png")).toBe("image/png:7");
    expect(await fire("https://capture.invalid/a/ok.png")).toBe("image/png:7");
    expect(await fire(local + "/a/ok.png", "fetch")).toBe("blockedbyclient");
    expect(await fire("https://outside.invalid/a/ok.png")).toBe("blockedbyclient");
    expect(await fire("https://capture.invalid/a/page.txt", "fetch")).toBe(
      'text/plain:7{"Access-Control-Allow-Origin":"*"}',
    );
    expect(await fire(local + "/a/ok.png", "document")).toBe("blockedbyclient");
    expect(await fire(local + "/a/page.txt", "document")).toBe("blockedbyclient");
    expect(await fire(local + "/a/page.txt")).toBe("blockedbyclient");
    expect(await fire(local + "/a/data.json", "fetch")).toBe("blockedbyclient");
    for (const path of [
      "/v1/marks",
      "/b/ok.png",
      "/a/sub/ok.png",
      "/a/unknown",
      "/a/missing.png",
      "/a/link.png",
      "/a/x.svg",
      "/a/video.mp4",
      "/a/folder.png",
    ]) {
      expect(await fire(local + path), path).toBe("blockedbyclient");
    }
    truncateSync(join(dir, "large.png"), MAX_BODY_BYTES);
    expect(await fire(local + "/a/large.png")).toBe(`image/png:${MAX_BODY_BYTES}`);
    truncateSync(join(dir, "large.png"), MAX_BODY_BYTES + 1);
    expect(await fire(local + "/a/large.png")).toBe("blockedbyclient");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
