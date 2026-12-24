export const loadOnce = <A>(load: () => Promise<A>): (() => Promise<A>) => {
  let pending: Promise<A> | null = null;
  return () => {
    pending ??= load();
    return pending;
  };
};

export const loadHighlights = loadOnce(() => import("@pierre/highlights"));

export type HighlightsModule = Awaited<ReturnType<typeof loadHighlights>>;

export const highlightThemes = (highlights: HighlightsModule) =>
  ({ themes: { light: highlights.pierreLight, dark: highlights.pierreDark }, defaultColor: false }) as const;

const scriptJson = (value: string): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export const copyScript = (code: string): string =>
  `<script>(() => {const code = ${scriptJson(code)};const button = document.querySelector(".desk-code__copy");if (!button) return;let reset;button.parentElement.addEventListener("click", (event) => {if (event.target !== button && getSelection().toString()) return;window.desk.copyToClipboard(code);button.textContent = "Copied";clearTimeout(reset);reset = setTimeout(() => {button.textContent = "Copy";}, 1500);});})();</script>`;
