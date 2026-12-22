import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Desk } from "./Desk";
import { resetEngine, setEngine, type DraughHost } from "./host";
import stylesCss from "./styles.css?inline";

export type { DraughHost, HostRouter, LiveTransport, Route, ThemeTokenName, ThemeTokens } from "./host";
export { THEME_TOKEN_NAMES, createDefaultRouter, hostSandboxOrigin } from "./host";
export { findTrustedSourceFrame, isTrustedBridgeEvent, isTrustedBridgeOrigin } from "./engine/frameTrust";

export interface ViewerHandle {
  unmount(): void;
}

const FONT_FACE_RE = /@font-face\s*\{[^}]*\}/g;
const FONT_STYLE_ID = "draugh-embed-fonts";

export function shadowCss(css: string): string {
  return css
    .replace(FONT_FACE_RE, "")
    .replace(/:root\[([^\]]+)\]/g, ":host([$1])")
    .replace(/:root\b/g, ":host")
    .replace(/\bhtml,\s*body,\s*#root\s*\{/g, ":host,\n.draugh-root {")
    .replace(/(^|\n)html\s*\{/g, "$1:host {");
}

function installFontsInDocument(css: string): void {
  if (document.getElementById(FONT_STYLE_ID)) return;
  const fonts = css.match(FONT_FACE_RE);
  if (!fonts) return;
  const style = document.createElement("style");
  style.id = FONT_STYLE_ID;
  style.textContent = fonts.join("\n");
  document.head.append(style);
}

const EMBED_BASE_CSS = `
:host { display: block; position: relative; overflow: hidden; }
.draugh-root { position: absolute; inset: 0; }
`;

export function mountViewer(el: HTMLElement, host: DraughHost = {}): ViewerHandle {
  const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
  installFontsInDocument(stylesCss);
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
