import { generateNKeysBetween } from "fractional-indexing";
import type { Board, Card, InkPoint, InkShape } from "../types";

/**
 * Standalone-dev board shown only when GET /v1/board is unreachable.
 * Live cards use inline `srcdoc` documents that speak the same postMessage bridge as /s/:id.
 */

const PALETTE_TOKEN = "__PALETTE__";

const DOC_TOKENS = `
html[data-palette="light"]{--ground:#ffffff;--surface:#f6f6f7;--ink:#111113;--soft:#52525b;--faint:#8e8e93;--rule:#e5e5ea;--blue:#2f3cff;--blue-soft:#6366f1}
html[data-palette="black"]{--ground:#09090b;--surface:#111114;--ink:#f2f2f2;--soft:#a1a1aa;--faint:#71717a;--rule:#232329;--blue:#2f3cff;--blue-soft:#98a0ff}
html[data-palette="night"]{--ground:#101028;--surface:#0a0a1e;--ink:#f2f2f2;--soft:#adb0d0;--faint:#7275a0;--rule:#2a2c57;--blue:#2f3cff;--blue-soft:#98a0ff}
*{box-sizing:border-box;margin:0}
html,body{background:var(--surface);color:var(--ink)}
body{font:400 14px/1.5 "Instrument Sans",system-ui,sans-serif;text-wrap:pretty;-webkit-font-smoothing:antialiased}
.serif{font-family:Newsreader,Georgia,serif;font-weight:400;text-wrap:balance;margin-left:-0.045em}
.mono{font:400 11px/1.4 "IBM Plex Mono",ui-monospace,monospace;letter-spacing:0.02em;color:var(--faint)}
a{color:inherit}
.primary{display:inline-block;padding:10px 16px;border-radius:3px;background:var(--blue);color:#fff;text-decoration:none;font-weight:500}
.ghost{display:inline-block;padding:10px 16px;border-radius:3px;border:1px solid var(--rule);color:var(--soft);text-decoration:none}
`;

const DOC_BRIDGE = `
addEventListener("message",function(e){var d=e.data;if(d&&d.type==="desk:palette"){document.documentElement.dataset.palette=d.palette}});
new ResizeObserver(function(){parent.postMessage({type:"desk:height",height:document.documentElement.scrollHeight},"*")}).observe(document.documentElement);
document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();parent.postMessage({type:"desk:open",href:a.href},"*")});
`;

function doc(css: string, body: string): string {
  return `<!doctype html><html data-palette="${PALETTE_TOKEN}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400&family=Instrument+Sans:wght@400;500&family=Newsreader:opsz,wght@6..72,400&display=swap"><style>${DOC_TOKENS}${css}</style></head><body>${body}<script>${DOC_BRIDGE}</script></body></html>`;
}

export const withPalette = (srcdoc: string, palette: string): string => srcdoc.split(PALETTE_TOKEN).join(palette);

const HERO_DOC = doc(
  `main{padding:48px 48px 40px;display:grid;gap:20px;min-height:100vh;align-content:center}
h1{font-size:56px;line-height:1.02;letter-spacing:-0.02em;max-width:12ch}
.lede{color:var(--soft);font-size:16px;max-width:44ch}
.row{display:flex;gap:12px;align-items:center;margin-top:8px}`,
  `<main><p class="mono">desk / review floor</p><h1 class="serif">Review the work where it lives.</h1><p class="lede">Live artifacts on a quiet drafting floor. A red pen for people, a clean contract for agents, and nothing in between.</p><div class="row"><a class="primary" href="https://example.com/board">Open the board</a><a class="ghost" href="https://example.com/contract">Read the contract</a></div></main>`,
);

const MOBILE_DOC = doc(
  `main{padding:28px 20px;display:grid;gap:16px}
h1{font-size:32px;line-height:1.05;letter-spacing:-0.01em}
.lede{color:var(--soft)}
.primary{text-align:center;padding:8px 12px;font-size:13px}`,
  `<main><p class="mono">desk / mobile</p><h1 class="serif">Review the work where it lives.</h1><p class="lede">Live artifacts, red pen, clean agent contract.</p><a class="primary" href="https://example.com/board">Open the board</a><p class="mono">v1 · 390 × 844</p></main>`,
);

const BRIEF_DOC = doc(
  `main{padding:28px 24px;display:grid;gap:14px}
h1{font-size:28px;line-height:1.1}
ul{padding-left:16px;display:grid;gap:8px;color:var(--soft)}
li::marker{color:var(--faint)}`,
  `<main><p class="mono">brief.md</p><h1 class="serif">Landing hero, round three</h1><ul><li>One sentence promise, serif, regular weight.</li><li>Single primary action. Everything else is a ghost.</li><li>Hold the 4px rhythm; no bubbly radii.</li><li>Ship a mobile pass at 390 wide.</li></ul><p class="mono">owner tri@mac · due fri</p></main>`,
);

function freehandLoop(cx: number, cy: number, rx: number, ry: number): InkPoint[] {
  const points: InkPoint[] = [];
  const steps = 64;
  for (let i = 0; i <= steps * 1.12; i++) {
    const t = (i / steps) * Math.PI * 2 - 0.6;
    const wobble = 1 + Math.sin(t * 3) * 0.035 + Math.cos(t * 5) * 0.02;
    const drift = 1 + (i / steps) * 0.06;
    points.push([cx + Math.cos(t) * rx * wobble * drift, cy + Math.sin(t) * ry * wobble, 0.35 + 0.3 * Math.sin((i / steps) * Math.PI)]);
  }
  return points;
}

function underline(x: number, y: number, w: number): InkPoint[] {
  const points: InkPoint[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    points.push([x + t * w, y + Math.sin(t * Math.PI * 2) * 2.5 + t * 3, 0.3 + 0.4 * Math.sin(t * Math.PI)]);
  }
  return points;
}

const [k1, k2, k3, k4] = generateNKeysBetween(null, null, 4);

const cards: Card[] = [
  { id: "brief", kind: "md", title: "brief.md", rev: 1, order: k1 ?? "a0", frame: { x: 0, y: 64, w: 300, h: 336 }, srcdoc: BRIEF_DOC },
  { id: "hero", kind: "html", title: "hero.html", rev: 3, order: k2 ?? "a1", frame: { x: 400, y: 0, w: 640, h: 400 }, srcdoc: HERO_DOC },
  { id: "hero-mobile", kind: "html", title: "hero-mobile.html", rev: 1, order: k3 ?? "a2", frame: { x: 1136, y: 0, w: 260, h: 480 }, srcdoc: MOBILE_DOC },
  {
    id: "x-1874402211",
    kind: "x-post",
    title: "x.com/studio_ink",
    rev: 1,
    order: k4 ?? "a3",
    frame: { x: 400, y: 496, w: 400, h: 248 },
    x: {
      url: "https://x.com/studio_ink/status/1874402211",
      author: { name: "Studio Ink", handle: "studio_ink" },
      text: "Best review tool we ever used was a printout and a red pen. The trick is keeping the artifact live and the pen dumb.",
      createdAt: "2026-11-28T16:20:00Z",
      quote: { author: { name: "Margin Notes", handle: "marginnotes" }, text: "Annotation is a conversation with the thing itself, not a ticket about it." },
      mediaUrls: [],
    },
  },
];

const ink: InkShape[] = [
  { id: "ink-m1-loop", kind: "stroke", seed: 11, markId: "m1", cardId: "hero", size: 5, points: freehandLoop(640, 148, 236, 66) },
  { id: "ink-m1-arrow", kind: "arrow", seed: 4821, markId: "m1", cardId: "hero", x1: 1000, y1: -60, x2: 872, y2: 120 },
  { id: "ink-m2-box", kind: "rect", seed: 9137, markId: "m2", cardId: "hero-mobile", x1: 1148, y1: 300, x2: 1384, y2: 352, fill: true },
  { id: "ink-free-underline", kind: "stroke", seed: 3, cardId: "brief", size: 4, points: underline(24, 216, 196) },
];

export const FALLBACK_BOARD: Board = {
  seq: 0,
  cards,
  frames: [],
  edges: [
    { id: "e-brief-hero", from: "brief", to: "hero" },
    { id: "e-hero-mobile", from: "hero", to: "hero-mobile" },
    { id: "e-x-hero", from: "x-1874402211", to: "hero" },
  ],
  marks: [
    { id: "m1", label: "#m1", cardId: "hero", status: "open", note: { text: "headline is shouting — keep it 400 and tighten the measure", dx: -96, dy: -120 } },
    { id: "m2", label: "#m2", cardId: "hero-mobile", status: "seen", note: { text: "tap target feels cramped", dx: 32, dy: 296 } },
  ],
  ink,
};
