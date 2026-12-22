import type { DialogMode } from "../components/GenerateDialog";

export type Drawer = "activity" | "timeline";
export type Popover = "search" | "overflow" | DialogMode;
export type OverlayModal = "palette" | "shortcuts";

export interface WorkspaceNav {
  readonly boards: readonly { readonly id: string; readonly name: string; readonly project: string }[];
  readonly onSelectBoard: (id: string) => void;
  readonly onOpenFeed: () => void;
  readonly onToggleSidebar: () => void;
}
