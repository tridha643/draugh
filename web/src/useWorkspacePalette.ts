import { useCallback, useState } from "react";
import type { Palette } from "../../src/domain/board-values";
import type { ThemePickerProps } from "./components/ThemePicker";
import type { WorkspaceClient } from "./engine/workspaceClient";
import { livePalette } from "./primitives/liveCardFrames";

export function useWorkspacePalette(client: WorkspaceClient, boardId: string) {
  const [workspacePalette, setWorkspacePalette] = useState<Palette | null>(null);
  const onPalette = useCallback(
    (palette: Palette) => {
      setWorkspacePalette(palette);
      void client.setPalette(palette, boardId);
    },
    [client, boardId],
  );
  const themePicker: ThemePickerProps = { palette: workspacePalette ?? livePalette(), onPalette };
  return { workspacePalette, setWorkspacePalette, themePicker };
}
