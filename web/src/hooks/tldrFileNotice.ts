import type { UseBoardChromeOptions } from "./boardChromeOptions";

export const showTldrNotice = (
  toasts: UseBoardChromeOptions["toasts"],
  text: string,
  warnings: readonly string[],
): number =>
  toasts.show({ text: [text, ...warnings].join(". "), ms: warnings.length ? 8500 : 3000 });
