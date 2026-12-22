

export type SidebarEdit =
  | { readonly kind: "new-project" }
  | { readonly kind: "new-board"; readonly projectId: string }
  | { readonly kind: "rename-project"; readonly id: string }
  | { readonly kind: "rename-board"; readonly id: string };

export type SidebarMenu =
  | { readonly kind: "board"; readonly id: string }
  | { readonly kind: "project"; readonly id: string };

const editTarget = (editing: SidebarEdit): string | undefined =>
  editing.kind === "new-project" ? undefined : editing.kind === "new-board" ? editing.projectId : editing.id;
export const isSidebarEditing = (editing: SidebarEdit | null, kind: SidebarEdit["kind"], id: string): boolean =>
  editing !== null && editing.kind === kind && editTarget(editing) === id;
export const isSidebarMenuOpen = (openMenu: SidebarMenu | null, kind: SidebarMenu["kind"], id: string): boolean =>
  openMenu !== null && openMenu.kind === kind && openMenu.id === id;
