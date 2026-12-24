export type Drawer = "activity" | "timeline";
export type DialogMode = "ask" | "moodboard" | "mermaid" | "text-to-diagram" | "embed";
export type Popover = "search" | "overflow" | DialogMode;
export type OverlayModal = "palette" | "shortcuts" | "account";
export type WelcomeAction = "note" | "pen" | "text-to-diagram" | "image" | OverlayModal;

export interface WorkspaceNav {
  readonly boards: readonly { readonly id: string; readonly name: string; readonly project: string }[];
  readonly onSelectBoard: (id: string) => void;
  readonly onOpenFeed: () => void;
  readonly onToggleSidebar: () => void;
}
