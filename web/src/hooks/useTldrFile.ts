import { useCallback } from "react";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

export function useTldrFile(options: UseBoardChromeOptions): (file?: File) => Promise<void> {
  const { appRef, boardId, camera, selection, setToolFromPointer, showToast, stateRef, toasts } = options;

  return useCallback(async (file?: File) => {
    const root = appRef.current;
    const leftBoard = () => !root || appRef.current !== root;
    const importCanvas = async (source: File) => {
      const [{ importTldrFile }, json] = await Promise.all([import("./tldrFileImport"), source.text()]);
      const current = stateRef.current;
      if (leftBoard() || current.readonly || !current.loaded) return;
      importTldrFile(options, json);
    };
    const exportCanvas = async () => {
      const { downloadTldrFile } = await import("./tldrFileExport");
      if (leftBoard()) return;
      downloadTldrFile(options);
    };
    try {
      await (file ? importCanvas(file) : exportCanvas());
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not process .tldr file");
    }
  }, [appRef, boardId, camera, selection, setToolFromPointer, showToast, stateRef, toasts]);
}
