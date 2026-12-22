import { useCallback, useEffect, useRef, useState } from "react";
import type { DeskClient } from "../engine/server-sync/deskClient";
import { applyPalette } from "../host";
import { postPalette } from "../primitives/liveCardFrames";
import { PALETTES, type Palette } from "../../../src/domain/board-values";

const PALETTE_KEY = "desk.palette";

function storedPalette(): Palette {
  try {
    const v = localStorage.getItem(PALETTE_KEY);
    return PALETTES.includes(v as Palette) ? (v as Palette) : "night";
  } catch {
    return "night";
  }
}

export function useBoardPalette(client: DeskClient, workspacePalette?: Palette | null, onPaletteChange?: (palette: Palette) => void) {
  const [palette, setPalette] = useState<Palette>(() => workspacePalette ?? storedPalette());
  const onChangeRef = useRef(onPaletteChange);
  onChangeRef.current = onPaletteChange;

  useEffect(() => {
    if (workspacePalette) setPalette(workspacePalette);
  }, [workspacePalette]);

  useEffect(() => {
    applyPalette(palette);
    postPalette(palette);
    try {
      localStorage.setItem(PALETTE_KEY, palette);
    } catch {}
  }, [palette]);

  const adoptServerPalette = useCallback((next: Palette) => {
    setPalette(next);
    onChangeRef.current?.(next);
  }, []);

  const choosePalette = useCallback((next: Palette) => {
    adoptServerPalette(next);
    void client.setPalette(next);
  }, [adoptServerPalette, client]);

  return { palette, setPalette, adoptServerPalette, choosePalette };
}
