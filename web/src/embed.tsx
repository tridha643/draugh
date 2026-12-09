// Embeddable-engine entry. A host (T3 Code, an IDE webview, a hosted cloud shell) calls mountViewer(el, host) to
// render the Draugh canvas into a shadow root inside `el`. Styles, palette, and modals stay scoped to that root;
// the host owns the API base URL, routing, read-only mode, and branding.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Desk } from "./Desk";
import { resetEngine, setEngine, type DraughHost } from "./host";
import stylesCss from "./styles.css?inline";

export type { DraughHost, HostRouter, LiveTransport, Route, ThemeTokenName, ThemeTokens } from "./host";
export { THEME_TOKEN_NAMES, createDefaultRouter, hostSandboxOrigin } from "./host";
export { findTrustedSourceFrame, isTrustedBridgeEvent, isTrustedBridgeOrigin } from "./engine/bridge";

export interface ViewerHandle {
  /** Unmounts React, removes the engine's shadow content, and resets the engine for the next mount. */
  unmount(): void;
}

const FONT_FACE_RE = /@font-face\s*\{[^}]*\}/g;
const FONT_STYLE_ID = "draugh-embed-fonts";

/**
 * The stylesheet's document-level selectors match nothing inside a shadow root, so re-home them: `:root[...]`
 * palette rules become `:host([...])`, bare `:root` becomes `:host`, and the `html, body, #root` box becomes the
 * host plus the engine root. `@font-face` rules only work at document level, so they are stripped here.
 */
export function shadowCss(css: string): string {
  return css
    .replace(FONT_FACE_RE, "")
    .replace(/:root\[([^\]]+)\]/g, ":host([$1])")
    .replace(/:root\b/g, ":host")
    .replace(/\bhtml,\s*body,\s*#root\s*\{/g, ":host,\n.draugh-root {")
    .replace(/(^|\n)html\s*\{/g, "$1:host {");
}

/** `@font-face` rules hoisted into the document once, since shadow roots ignore them. */
function installFonts(css: string): void {
  if (document.getElementById(FONT_STYLE_ID)) return;
  const fonts = css.match(FONT_FACE_RE);
  if (!fonts) return;
  const style = document.createElement("style");
  style.id = FONT_STYLE_ID;
  style.textContent = fonts.join("\n");
  document.head.append(style);
}

/** `:host` stands in for `<body>`: a positioned box the canvas fills exactly. */
const EMBED_BASE_CSS = `
:host { display: block; position: relative; overflow: hidden; }
.draugh-root { position: absolute; inset: 0; }
`;

/**
 * Mount the Draugh canvas into `el` (it attaches or reuses an open shadow root). Without a host the engine runs
 * like the self-hosted page: same-origin API, `?board=` routing, live writes.
 */
export function mountViewer(el: HTMLElement, host: DraughHost = {}): ViewerHandle {
  const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
  installFonts(stylesCss);
  const style = document.createElement("style");
  style.textContent = shadowCss(stylesCss) + EMBED_BASE_CSS;
  const mount = document.createElement("div");
  mount.className = "draugh-root";
  shadow.append(style, mount);
  setEngine(host, el, mount);
  const root = createRoot(mount);
  root.render(
    <StrictMode>
      <Desk />
    </StrictMode>,
  );
  return {
    unmount() {
      root.unmount();
      style.remove();
      mount.remove();
      delete el.dataset.palette;
      resetEngine();
    },
  };
}
