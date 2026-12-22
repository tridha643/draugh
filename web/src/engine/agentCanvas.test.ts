import { describe, expect, it } from "vitest";
import type { AgentPrimitive } from "../types";
import { primitiveFrames, primitiveToInk, seedOf } from "./agentCanvas";
import { focusTargetOf } from "./server-sync/deskEvents";
import { normalizeBoard } from "./server-sync/boardDecode";
import { toPrimitive } from "./server-sync/inkDecode";
import { parseBridgeMessage } from "./bridge";
import { elementBadge } from "./agentPaste";
import { noteWire } from "./noteWire";
import { availableXModes } from "../primitives/XPostCard";
import { readerImages } from "../primitives/XReader";

const prim = (over: Partial<AgentPrimitive>): AgentPrimitive => ({ id: "p1", kind: "rect", x: 10, y: 20, w: 100, h: 50, color: "#2f3cff", ...over });

describe("agentCanvas", () => {
  it("maps agent shapes onto colored ink with stable seeds", () => {
    expect(seedOf("p1")).toBe(seedOf("p1"));
    expect(seedOf("p1")).not.toBe(seedOf("p2"));
    expect(primitiveToInk(prim({ fillStyle: "hachure" }))).toEqual({
      id: "agent-p1",
      seed: seedOf("p1"),
      color: "#2f3cff",
      kind: "rect",
      x1: 10,
      y1: 20,
      x2: 110,
      y2: 70,
      fillStyle: "hachure",
    });
    expect(primitiveToInk(prim({ kind: "arrow", w: 80, h: -10, routing: "curved" }))).toMatchObject({ kind: "arrow", x2: 90, y2: 10, routing: "curved" });
    expect(primitiveToInk(prim({ kind: "text", text: "Hi", h: 200 }))).toMatchObject({ kind: "text", text: "Hi", size: 72, y: 92 });
    expect(primitiveToInk(prim({ kind: "text", h: 0 }))).toMatchObject({ text: "", size: 20 });
    expect(primitiveToInk(prim({ kind: "frame" }))).toBeNull();
  });

  it("carries a text primitive's fontFamily onto its ink, and omits it when absent", () => {
    expect(primitiveToInk(prim({ kind: "text", text: "Mono", fontFamily: "mono" }))).toMatchObject({ kind: "text", fontFamily: "mono" });
    expect(primitiveToInk(prim({ kind: "text", text: "Sketch", fontFamily: "excalidraw" }))).toMatchObject({ fontFamily: "excalidraw" });
    expect(primitiveToInk(prim({ kind: "text", text: "Default" }))).not.toHaveProperty("fontFamily");
    expect(toPrimitive({ ...prim({ kind: "text" }), fontFamily: "sans" })).toMatchObject({ fontFamily: "sans" });
  });

  it("normalizes agent frames into read-only canvas frames", () => {
    expect(primitiveFrames([prim({ kind: "frame", text: "Flow", w: -100, h: -50 }), prim({ id: "p2" })])).toEqual([
      { id: "agent-p1", name: "Flow", x: -90, y: -30, w: 100, h: 50 },
    ]);
  });
});

describe("agent canvas over the wire", () => {
  it("reads primitives from the board, defaulting color and dropping junk", () => {
    const { board } = normalizeBoard({
      primitives: [
        { id: "p1", kind: "ellipse", x: 1, y: 2, w: 3, h: 4, color: "javascript:x", routing: "zigzag", fillStyle: "solid", text: "t" },
        { id: "p2", kind: "unknown-shape" },
        null,
      ],
    });
    expect(board.primitives).toEqual([{ id: "p1", kind: "ellipse", x: 1, y: 2, w: 3, h: 4, color: "#2f3cff", text: "t", fillStyle: "solid" }]);
    expect(toPrimitive({ id: "p3", kind: "line", routing: "elbow", color: "#00AA88" })).toMatchObject({ x: 0, routing: "elbow", color: "#00AA88" });
  });

  it("parses viewport.focus targets", () => {
    const ev = (data: Record<string, unknown>, type = "viewport.focus") => ({ seq: 3, type, data });
    expect(focusTargetOf(ev({ focus: { cardId: "hero", bounds: null } }))).toEqual({ cardId: "hero", bounds: null });
    expect(focusTargetOf(ev({ focus: { cardId: null, bounds: { x: 1, y: 2, w: 3, h: 4 } } }))).toEqual({ cardId: null, bounds: { x: 1, y: 2, w: 3, h: 4 } });
    expect(focusTargetOf(ev({ cardId: "flat" }))).toEqual({ cardId: "flat", bounds: null });
    expect(focusTargetOf(ev({ focus: { bounds: { x: 0, y: 0, w: 0, h: 4 } } }))).toBeNull();
    expect(focusTargetOf(ev({ cardId: "hero" }, "card.written"))).toBeNull();
  });
});

describe("bridge element picker", () => {
  it("parses picked elements with server caps and inspect cancels", () => {
    const picked = parseBridgeMessage({
      type: "desk:element-picked",
      selector: "s".repeat(300),
      tag: "button",
      textSnippet: 5,
      outerHtmlSnippet: "<button>",
      rect: { x: 4, y: "no", w: 80, h: 20 },
    });
    expect(picked).toEqual({
      kind: "picked",
      element: { selector: "s".repeat(240), tag: "button", textSnippet: "", outerHtmlSnippet: "<button>", rect: { x: 4, y: 0, w: 80, h: 20 } },
      rect: { x: 4, y: 0, w: 80, h: 20 },
    });
    const styled = parseBridgeMessage({
      type: "desk:element-picked",
      selector: "p",
      styles: { fontSize: "16px", color: "c".repeat(200), ["k".repeat(41)]: "x", opacity: 1, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, "1px"])) },
    });
    const styles = styled?.kind === "picked" ? styled.element.styles : undefined;
    expect(styles).toMatchObject({ fontSize: "16px", color: "c".repeat(160) });
    expect(Object.keys(styles ?? {})).toHaveLength(24);
    expect(styles).not.toHaveProperty("opacity");
    expect(parseBridgeMessage({ type: "desk:element-picked", selector: "a", styles: { k: 1 } })).not.toHaveProperty("element.styles");
    expect(parseBridgeMessage({ type: "desk:element-picked", selector: "" })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:element-picked", selector: "a" })).toMatchObject({ rect: { x: 0, y: 0, w: 0, h: 0 } });
    expect(parseBridgeMessage({ type: "desk:inspect-cancel" })).toEqual({ kind: "inspect-cancel" });
  });
});

describe("element notes", () => {
  const element = { selector: "main > button.btn.btn-primary:nth-of-type(2)", tag: "button", textSnippet: "Ship", outerHtmlSnippet: "<button>" };

  it("renders a compact tag badge from the selector", () => {
    expect(elementBadge(element.selector)).toBe("<button.btn.btn-primary>");
    expect(elementBadge("#hero\\:top > p")).toBe("<p>");
    expect(elementBadge("#hero\\:top")).toBe("<#hero:top>");
  });

  it("keeps target.element on the wire so PATCH never drops it", () => {
    const frame = { x: 0, y: 0, w: 100, h: 100 };
    const wire = noteWire({ cardId: "hero", note: { text: "", dx: 32, dy: 10 }, element }, frame);
    expect(wire.target).toEqual({ cardId: "hero", x: 0, y: 0, w: 100, h: 100, element });
    expect(noteWire({ cardId: "hero", note: { text: "", dx: 32, dy: 10 } }, frame).target).not.toHaveProperty("element");
  });
});

describe("XPostCard modes", () => {
  const post = { url: "https://x.com/a/status/1", author: { name: "A", handle: "a" }, text: "t", mediaUrls: ["https://video.twimg.com/v.mp4", "https://pbs.twimg.com/p.jpg"] };

  it("prefers native video, then the 2x shot, then reader text", () => {
    const video = { type: "video" as const, url: "https://video.twimg.com/v.mp4", poster: "https://pbs.twimg.com/v.jpg" };
    const snapshot = { url: "/a/x-1.png", width: 600, height: 400 };
    expect(availableXModes({ ...post, media: [video], snapshot }, true)).toEqual(["video", "shot", "reader"]);
    expect(availableXModes({ ...post, snapshot }, false)).toEqual(["reader"]);
    expect(availableXModes({ ...post, snapshot }, true)).toEqual(["shot", "reader"]);
    expect(availableXModes({ ...post, pending: true }, true)).toEqual(["reader"]);
    expect(availableXModes(undefined, true)).toEqual(["reader"]);
  });

  it("never puts an mp4 into the reader's image grid", () => {
    expect(readerImages(post)).toEqual(["https://pbs.twimg.com/p.jpg"]);
    expect(
      readerImages({
        ...post,
        media: [
          { type: "video", url: "https://video.twimg.com/v.mp4", poster: "https://pbs.twimg.com/v.jpg" },
          { type: "video", url: "https://video.twimg.com/w.mp4" },
          { type: "photo", url: "https://pbs.twimg.com/p.jpg" },
        ],
      }),
    ).toEqual(["https://pbs.twimg.com/v.jpg", "https://pbs.twimg.com/p.jpg"]);
  });
});
