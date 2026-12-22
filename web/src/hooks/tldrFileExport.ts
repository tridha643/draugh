import type { UseBoardChromeOptions } from "./boardChromeOptions";
import { exportTldr } from "../engine/tldrExport";
import { showTldrNotice } from "./tldrFileNotice";

export function downloadTldrFile(options: UseBoardChromeOptions): void {
  const { boardId, stateRef, toasts } = options;
  const { json, warnings } = exportTldr(stateRef.current.present());
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  link.download = boardId + ".tldr";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  showTldrNotice(toasts, "Exported canvas", warnings);
}
