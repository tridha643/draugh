import type { LayoutCapture, LayoutReport } from "../../domain/card-layout.ts";

// why: Chromium runs this entire function in an isolated world, with no access to module bindings.
export async function measureLayout(
  selector: string,
  failedStyles: readonly string[],
  assetOrigin: string,
): Promise<LayoutCapture["report"]> {
  await document.fonts.ready;
  let target;
  try {
    target = Document.prototype.querySelector.call(document, selector);
  } catch {
    return "invalid selector";
  }
  if (!target) return "no matching element";

  // why: IntersectionObserver uses Chromium's actual clipping chain, including positioned and transformed boxes.
  const intersection = (node: Element) =>
    new Promise<IntersectionObserverEntry>((resolve) => {
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) resolve(entry);
        observer.disconnect();
      });
      observer.observe(node);
    });
  const { boundingClientRect, intersectionRect } = await intersection(target);
  const rect = ({ x, y, width: w, height: h }: DOMRectReadOnly) => ({ x, y, w, h });

  // why: a named control shadows even native properties on a form, including id and parentElement.
  const getter = <T, K extends keyof T>(prototype: T, key: K) => {
    const get = Object.getOwnPropertyDescriptor(prototype, key)?.get;
    if (!get) throw new Error("Missing DOM getter");
    return (node: T): T[K] => get.call(node);
  };
  const parentOf = getter(Node.prototype, "parentElement");
  const childrenOf = getter(Element.prototype, "children");
  const tagOf = getter(Element.prototype, "localName");
  const idOf = getter(Element.prototype, "id");
  const scrollWidth = getter(Element.prototype, "scrollWidth");
  const scrollHeight = getter(Element.prototype, "scrollHeight");
  const clientWidth = getter(Element.prototype, "clientWidth");
  const clientHeight = getter(Element.prototype, "clientHeight");
  const root = document.documentElement;
  const body = document.body;
  const label = (element: Element) => {
    const steps: string[] = [];
    for (let node: Element | null = element; node && steps.length < 8; node = parentOf(node)) {
      const id = idOf(node);
      if (id) {
        steps.unshift(`#${CSS.escape(id.slice(0, 120))}`);
        break;
      }
      const parent = parentOf(node);
      if (node === body || !parent) {
        steps.unshift(tagOf(node));
        break;
      }
      const index = Array.prototype.indexOf.call(childrenOf(parent), node);
      steps.unshift(`${tagOf(node)}:nth-child(${index + 1})`);
    }
    return steps.join(" > ").slice(0, 240);
  };
  const axis = (excess: number, mode: string, viewport: boolean) => {
    if (!excess) return null;
    if (mode === "hidden" || mode === "clip") return "clipped";
    if (viewport || mode === "scroll" || mode === "auto") return "scroll";
    return "overflow";
  };
  const rootStyle = getComputedStyle(root);
  const bodyStyle = getComputedStyle(body);
  const viewportOverflow = () => {
    if (rootStyle.overflow !== "visible" || rootStyle.contain !== "none") return rootStyle;
    if (bodyStyle.display === "contents" || bodyStyle.display === "none" || bodyStyle.contain !== "none")
      return rootStyle;
    return bodyStyle;
  };
  const viewportStyle = viewportOverflow();

  const brokenAssets: string[] = [];
  const blockedAssets: string[] = [];
  const offline = (url: string) => /^(https?:|\/)/i.test(url);
  const mediaStatus = (node: HTMLMediaElement) => {
    if (!node.error && node.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE) return;
    if (offline(node.currentSrc || node.src)) return blockedAssets;
    const sources = node.querySelectorAll("source[src]");
    for (let i = 0; i < Math.min(20, sources.length); i++) {
      const source = sources.item(i);
      if (source instanceof HTMLSourceElement && offline(source.src)) return blockedAssets;
    }
    return brokenAssets;
  };
  const imageStatus = (node: HTMLImageElement) => {
    if (!node.complete || node.naturalWidth || !node.matches("[src], [srcset]")) return;
    const src = node.currentSrc || node.src;
    return offline(src) && !src.startsWith(assetOrigin + "/a/") ? blockedAssets : brokenAssets;
  };
  const assetStatus = (node: Element) => {
    if (node instanceof HTMLImageElement) return imageStatus(node);
    if (node instanceof HTMLMediaElement) return mediaStatus(node);
    if (node instanceof HTMLLinkElement && node.relList.contains("stylesheet") && !node.disabled) {
      if (failedStyles.includes(node.href)) return blockedAssets;
      if (!node.sheet) return brokenAssets;
    }
  };
  const overflow: Array<LayoutReport["overflow"][number]> = [];
  let truncated = false;
  const checkAsset = (node: Element) => {
    const issues = assetStatus(node);
    if (issues) {
      if (issues.length < 20) issues.push(label(node));
      else truncated = true;
    }
  };
  const check = (node: Element) => {
    checkAsset(node);
    if (node === body && viewportStyle === bodyStyle) return;
    const viewport = node === root;
    const css = viewport ? viewportStyle : getComputedStyle(node);
    const excessWidth = Math.max(0, scrollWidth(node) - (viewport ? innerWidth : clientWidth(node)));
    const excessHeight = Math.max(0, scrollHeight(node) - (viewport ? innerHeight : clientHeight(node)));
    if (!excessWidth && !excessHeight) return;
    if (overflow.length >= 20) {
      truncated = true;
      return;
    }
    overflow.push({
      element: label(node),
      excessWidth,
      excessHeight,
      x: axis(excessWidth, css.overflowX, viewport),
      y: axis(excessHeight, css.overflowY, viewport),
    });
  };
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
  const scan = (selected: Element) => {
    check(selected);
    let ancestor = parentOf(selected);
    for (let depth = 0; ancestor && depth < 128; depth++) {
      check(ancestor);
      ancestor = parentOf(ancestor);
    }
    const walker = document.createTreeWalker(selected, NodeFilter.SHOW_ELEMENT);
    let child = walker.nextNode();
    for (let i = 0; child && i < 2_000; i++) {
      if (child instanceof Element) check(child);
      child = walker.nextNode();
    }
    return truncated || ancestor !== null || child !== null;
  };
  return {
    element: label(target),
    rect: rect(boundingClientRect),
    styles,
    visibleRect: rect(intersectionRect),
    overflow,
    brokenAssets,
    blockedAssets,
    truncated: scan(target),
  };
}
