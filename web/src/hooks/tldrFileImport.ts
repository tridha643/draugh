import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { newId } from "./newIds";
import type { UseBoardChromeOptions } from "./boardChromeOptions";
import { importTldr } from "../engine/tldrImport";
import { showTldrNotice } from "./tldrFileNotice";

export function importTldrFile(options: UseBoardChromeOptions, json: string): void {
  const { camera, selection, setToolFromPointer, stateRef, toasts } = options;
  const current = stateRef.current;
  const { next, bounds, warnings } = importTldr(current.present(), json, newId("tldr"));
  current.commitBoard(next);
  selection.clearAllSelections({ includeEngaged: true });
  setToolFromPointer("select");
  camera.glideToBounds(bounds, 80, GLIDE_OMEGA_AUTO);
  showTldrNotice(toasts, "Imported canvas", warnings);
}
