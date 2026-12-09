// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { CANCEL_STEPS, cancelGesture, createDomJournal, withoutCarried, type GestureKind, type GestureRevert } from "./gesture";

const SVG = "http://www.w3.org/2000/svg";

afterEach(() => {
  document.body.innerHTML = "";
});

/** A card as React renders it: position and stack rank in inline style. */
function cardEl(x: number, y: number, z: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "card";
  el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  el.style.zIndex = String(z);
  document.body.append(el);
  return el;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  (parent ?? document.body).append(el);
  return el;
}

/** Records which revert steps ran; it has no way to commit, so a cancel can never reach the board or undo. */
function recorder(): GestureRevert & { readonly calls: string[] } {
  const journal = createDomJournal();
  const calls: string[] = [];
  const step = (name: string) => () => void calls.push(name);
  return {
    calls,
    journal: {
      style: journal.style,
      attr: journal.attr,
      rewind: () => {
        calls.push("rewind");
        journal.rewind();
      },
      get size() {
        return journal.size;
      },
    },
    settleCamera: step("settleCamera"),
    clearDraft: step("clearDraft"),
    clearInkDraft: step("clearInkDraft"),
    clearOverlays: step("clearOverlays"),
    endRig: step("endRig"),
    restoreSelection: step("restoreSelection"),
  };
}

describe("createDomJournal", () => {
  it("rewinds a card drag to the exact pre-gesture transform, stack rank and will-change", () => {
    const el = cardEl(10, 20, 2);
    const journal = createDomJournal();
    journal.style(el, "z-index", "9");
    journal.style(el, "will-change", "transform");
    for (let dx = 1; dx <= 60; dx++) journal.style(el, "transform", `translate3d(${10 + dx}px, 20px, 0)`);
    expect(el.style.transform).toBe("translate3d(70px, 20px, 0)");
    expect(journal.size).toBe(3);
    journal.rewind();
    expect(el.style.transform).toBe("translate3d(10px, 20px, 0)");
    expect(el.style.zIndex).toBe("2");
    expect(el.style.getPropertyValue("will-change")).toBe("");
    expect(journal.size).toBe(0);
  });

  it("removes styles and attributes the gesture added, and restores the ones it changed", () => {
    const ink = svgEl("g");
    const leader = svgEl("path", { d: "M 0 0 L 10 10" });
    const mid = svgEl("circle");
    const journal = createDomJournal();
    journal.style(ink, "transform", "translate(5px, 5px)");
    journal.attr(leader, "d", "M 5 5 L 15 15");
    journal.attr(mid, "cx", "40");
    journal.rewind();
    expect(ink.getAttribute("style") ?? "").toBe("");
    expect(leader.getAttribute("d")).toBe("M 0 0 L 10 10");
    expect(mid.hasAttribute("cx")).toBe(false);
  });

  it("is a no-op to rewind twice; a later gesture records fresh originals", () => {
    const el = cardEl(0, 0, 1);
    const journal = createDomJournal();
    journal.style(el, "transform", "translate3d(5px, 0px, 0)");
    journal.rewind();
    journal.rewind();
    expect(el.style.transform).toBe("translate3d(0px, 0px, 0)");
    // React commits a new position between gestures; the next drag must rewind to that, not the first one.
    el.style.transform = "translate3d(40px, 0px, 0)";
    journal.style(el, "transform", "translate3d(90px, 0px, 0)");
    journal.rewind();
    expect(el.style.transform).toBe("translate3d(40px, 0px, 0)");
  });
});

describe("frame drag over card-anchored ink", () => {
  /** A frame holding a card whose anchored ink renders inside the card's group, plus one free shape. */
  function scene() {
    const layer = svgEl("svg");
    const group = svgEl("g", { "data-card-ink-group": "c1" }, layer);
    const clip = svgEl("g", {}, group);
    const anchored = svgEl("g", { "data-ink-id": "anchored" }, clip);
    const free = svgEl("g", { "data-ink-id": "free" }, layer);
    return { group, anchored, free };
  }

  it("translates anchored ink only through its card's group, never twice", () => {
    const { group, anchored, free } = scene();
    expect(withoutCarried([anchored, free], [group])).toEqual([free]);
    expect(withoutCarried([anchored, free], [])).toEqual([anchored, free]);
  });

  it("leaves no inline transform on the group or the ink once the drag ends", () => {
    const { group, anchored, free } = scene();
    const journal = createDomJournal();
    for (const el of [group, ...withoutCarried([anchored, free], [group])]) journal.style(el, "transform", "translate(30px, 12px)");
    expect(anchored.style.transform).toBe("");
    journal.rewind();
    for (const el of [group, anchored, free]) expect(el.style.transform).toBe("");
  });
});

describe("cancelGesture", () => {
  const steps = (kind: GestureKind): string[] => {
    const fx = recorder();
    cancelGesture(kind, fx);
    return fx.calls;
  };

  it("rewinds the DOM and clears overlays first, for every kind", () => {
    for (const kind of Object.keys(CANCEL_STEPS) as GestureKind[]) expect(steps(kind).slice(0, 2)).toEqual(["rewind", "clearOverlays"]);
  });

  it("move: cards, notes and edges snap back and the carried rigging box returns to rest", () => {
    const fx = recorder();
    const el = cardEl(100, 100, 1);
    fx.journal.style(el, "transform", "translate3d(180px, 140px, 0)");
    cancelGesture("move", fx);
    expect(el.style.transform).toBe("translate3d(100px, 100px, 0)");
    expect(fx.calls).toEqual(["rewind", "clearOverlays", "endRig", "clearDraft"]);
  });

  it("rig (resize, rotate, endpoint and curve bend): drops the draft and the readout", () => {
    expect(steps("rig")).toEqual(["rewind", "clearOverlays", "endRig", "clearDraft"]);
  });

  it("edge bend: drops the bent draft", () => {
    expect(steps("edge-bend")).toEqual(["rewind", "clearOverlays", "clearDraft"]);
  });

  it("marquee: hides the rectangle and puts the pre-press selection back", () => {
    expect(steps("marquee")).toEqual(["rewind", "clearOverlays", "restoreSelection"]);
  });

  it("drawing: discards the in-progress stroke or shape", () => {
    expect(steps("draw")).toEqual(["rewind", "clearOverlays", "clearInkDraft"]);
  });

  it("eraser: restores every erased shape by dropping the draft", () => {
    expect(steps("erase")).toEqual(["rewind", "clearOverlays", "clearDraft"]);
  });

  it("frame drag: frame, cards and grouped ink go back; bound-arrow preview drops", () => {
    const fx = recorder();
    const frame = cardEl(0, 0, 0);
    fx.journal.style(frame, "transform", "translate3d(50px, 0px, 0)");
    cancelGesture("frame-move", fx);
    expect(frame.style.transform).toBe("translate3d(0px, 0px, 0)");
    expect(fx.calls).toEqual(["rewind", "clearOverlays", "clearDraft"]);
  });

  it("pan and pinch settle the camera where it is", () => {
    expect(steps("pan")).toEqual(["rewind", "clearOverlays", "settleCamera"]);
    expect(steps("pinch")).toEqual(["rewind", "clearOverlays", "settleCamera"]);
  });
});
