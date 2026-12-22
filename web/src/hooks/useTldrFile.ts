import { useCallback } from "react";
import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { newId } from "./newIds";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

export function useTldrFile(options: UseBoardChromeOptions): (file?: File) => Promise<void> {
  const { appRef, boardId, camera, selection, setToolFromPointer, showToast, stateRef, toasts } = options;

  return useCallback(async (file?: File) => {
    const root = appRef.current;
    const leftBoard = () => !root || appRef.current !== root;
    const notify = (text: string, warnings: string[]) =>
      toasts.show({ text: [text, ...warnings].join(". "), ms: warnings.length ? 8500 : 3000 });
    const importCanvas = async (source: File) => {
      const [{ importTldr }, json] = await Promise.all([import("../engine/tldrImport"), source.text()]);
      const current = stateRef.current;
      if (leftBoard() || current.readonly || !current.loaded) return;
      const { next, bounds, warnings } = importTldr(current.present(), json, newId("tldr"));
      current.commitBoard(next);
      selection.clearAllSelections({ includeEngaged: true });
      setToolFromPointer("select");
      camera.glideToBounds(bounds, 80, GLIDE_OMEGA_AUTO);
      notify("Imported canvas", warnings);
    };
    const exportCanvas = async () => {
      const { exportTldr } = await import("../engine/tldrExport");
      if (leftBoard()) return;
      const { json, warnings } = exportTldr(stateRef.current.present());
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      link.download = boardId + ".tldr";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      notify("Exported canvas", warnings);
    };
    try {
      await (file ? importCanvas(file) : exportCanvas());
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not process .tldr file");
    }
  }, [appRef, boardId, camera, selection, setToolFromPointer, showToast, stateRef, toasts]);
}
