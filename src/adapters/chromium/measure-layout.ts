import type { LayoutCapture, LayoutReport } from "../../domain/card-layout.ts";

// why: Chromium runs this entire function in an isolated world, with no access to module bindings.
export async function measureLayout(
  selector: string,
  failedStyles: readonly string[],
): Promise<LayoutCapture["report"]> {
  await document.fonts.ready;
  let target;
  try {
    target = document.querySelector(selector);
  } catch {
    return "invalid selector";
  }
  if (!target) return "no matching element";

  const label = (element: Element) => {
    const steps: string[] = [];
    for (let node: Element | null = element; node && steps.length < 8; node = node.parentElement) {
      if (node.id) {
        steps.unshift(`#${CSS.escape(node.id.slice(0, 120))}`);
        break;
      }
      if (node === document.body || node === document.documentElement) {
        steps.unshift(node.localName);
        break;
      }
      const index = Array.prototype.indexOf.call(node.parentElement?.children ?? [], node);
      steps.unshift(`${node.localName}:nth-child(${index + 1})`);
    }
    return steps.join(" > ").slice(0, 240);
  };
  const axis = (excess: number, mode: string) => {
    if (!excess) return null;
    if (mode === "scroll" || mode === "auto") return "scroll";
    if (mode === "hidden" || mode === "clip") return "clipped";
    return "overflow";
  };
  const broken = (node: Element) => {
    if (node instanceof HTMLImageElement) return node.complete && !node.naturalWidth && node.matches("[src], [srcset]");
    if (node instanceof HTMLMediaElement) return node.error !== null;
    return (
      node instanceof HTMLLinkElement &&
      node.relList.contains("stylesheet") &&
      !node.disabled &&
      (!node.sheet || failedStyles.includes(node.href))
    );
  };
  const overflow: Array<LayoutReport["overflow"][number]> = [];
  const brokenAssets: string[] = [];
  let truncated = false;
  const check = (node: Element, css: CSSStyleDeclaration) => {
    if (broken(node)) {
      if (brokenAssets.length < 20) brokenAssets.push(label(node));
      else truncated = true;
    }
    const excessWidth = Math.max(0, node.scrollWidth - node.clientWidth);
    const excessHeight = Math.max(0, node.scrollHeight - node.clientHeight);
    if (!excessWidth && !excessHeight) return;
    if (overflow.length >= 20) {
      truncated = true;
      return;
    }
    overflow.push({
      element: label(node),
      excessWidth,
      excessHeight,
      x: axis(excessWidth, css.overflowX),
      y: axis(excessHeight, css.overflowY),
    });
  };

  const { x, y, width: w, height: h } = target.getBoundingClientRect();
  let left = Math.max(0, x);
  let top = Math.max(0, y);
  let right = Math.min(innerWidth, x + w);
  let bottom = Math.min(innerHeight, y + h);
  const style = getComputedStyle(target);
  const properties = [
    "display",
    "position",
    "box-sizing",
    "overflow-x",
    "overflow-y",
    "padding",
    "margin",
    "gap",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "white-space",
    "color",
    "background-color",
    "visibility",
    "opacity",
  ];
  const styles = Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name).slice(0, 160)]));
  check(target, style);
  const clipTo = (node: Element) => {
    const css = getComputedStyle(node);
    check(node, css);
    const box = node.getBoundingClientRect();
    if (css.overflowX !== "visible") {
      left = Math.max(left, box.x + node.clientLeft);
      right = Math.min(right, box.x + node.clientLeft + node.clientWidth);
    }
    if (css.overflowY !== "visible") {
      top = Math.max(top, box.y + node.clientTop);
      bottom = Math.min(bottom, box.y + node.clientTop + node.clientHeight);
    }
  };
  let ancestor = target.parentElement;
  for (let depth = 0; ancestor && depth < 128; depth++) {
    clipTo(ancestor);
    ancestor = ancestor.parentElement;
  }
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_ELEMENT);
  let child = walker.nextNode();
  for (let i = 0; child && i < 2_000; i++) {
    if (child instanceof Element) check(child, getComputedStyle(child));
    child = walker.nextNode();
  }
  return {
    element: label(target),
    rect: { x, y, w, h },
    styles,
    visibleRect: { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) },
    overflow,
    brokenAssets,
    truncated: truncated || ancestor !== null || child !== null,
  };
}
