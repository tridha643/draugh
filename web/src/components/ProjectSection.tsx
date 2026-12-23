import { useState, type ReactElement } from "react";
import { DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";
import type { BoardSummary, ProjectGroup } from "../engine/workspace";
import { Icon } from "../primitives/icons";
import { type BoardListProps, BoardRow } from "./BoardRow";
import { SidebarIconButton, SidebarActionMenu } from "./SidebarActionMenu";
import { SidebarNameInput } from "./SidebarNameInput";
import { type SidebarEdit, type SidebarMenu, isSidebarEditing, isSidebarMenuOpen } from "./sidebarEdit";
import { NEW_BOARD_HINT } from "./sidebarShortcuts";

export interface ProjectListProps extends BoardListProps {
  readonly onRenameProject: (id: string, name: string) => void;
  readonly onDeleteProject: (id: string) => void;
  readonly onCreateBoard: (projectId: string, name: string) => void;
}

interface ProjectSectionProps extends ProjectListProps {
  readonly group: ProjectGroup;
  readonly defaultCollapsed: boolean;
  readonly filtering: boolean;
  readonly editing: SidebarEdit | null;
  readonly setEditing: (next: SidebarEdit | null) => void;
  readonly openMenu: SidebarMenu | null;
  readonly setOpenMenu: (next: SidebarMenu | null) => void;
}

interface ProjectHeaderProps {
  readonly project: ProjectGroup["project"];
  readonly activeCount: number;
  readonly collapsed: boolean;
  readonly renaming: boolean;
  readonly menuOpen: boolean;
  readonly setEditing: (next: SidebarEdit | null) => void;
  readonly setOpenMenu: (next: SidebarMenu | null) => void;
  readonly onToggle: () => void;
  readonly onNewBoard: () => void;
  readonly onRenameProject: (id: string, name: string) => void;
  readonly onDeleteProject: (id: string) => void;
}

function ProjectHeader({
  project,
  activeCount,
  collapsed,
  renaming,
  menuOpen,
  setEditing,
  setOpenMenu,
  onToggle,
  onNewBoard,
  onRenameProject,
  onDeleteProject,
}: ProjectHeaderProps): ReactElement {
  const done = (): void => setEditing(null);
  const closeMenu = (): void => setOpenMenu(null);
  if (renaming) {
    return (
      <div className="ws-project__row" data-editing="">
        <SidebarNameInput
          initial={project.name}
          label="Project name"
          onCommit={(name) => {
            done();
            onRenameProject(project.id, name);
          }}
          onCancel={done}
        />
      </div>
    );
  }
  return (
    <div className="ws-project__row">
      <button
        type="button"
        className="ws-project__toggle"
        aria-expanded={!collapsed}
        onClick={onToggle}
        onDoubleClick={() => setEditing({ kind: "rename-project", id: project.id })}
      >
        <span className="ws-project__name">{project.name}</span>
        <span className="ws-chevron" data-collapsed={collapsed || undefined}>
          <Icon name="play" size={8} filled />
        </span>
        {collapsed && activeCount > 0 && <span className="ws-project__count">{activeCount}</span>}
      </button>
      <span className="ws-project__actions">
        <SidebarIconButton
          icon="more"
          label={`Actions for ${project.name}`}
          expanded={menuOpen}
          onClick={() => setOpenMenu(menuOpen ? null : { kind: "project", id: project.id })}
        />
        <SidebarIconButton
          icon="plus"
          label={`New board in ${project.name} (${NEW_BOARD_HINT})`}
          onClick={onNewBoard}
        />
      </span>
      {menuOpen && (
        <SidebarActionMenu
          label={`Actions for ${project.name}`}
          onRename={() => setEditing({ kind: "rename-project", id: project.id })}
          onDelete={project.id !== DEFAULT_PROJECT_SLUG ? () => onDeleteProject(project.id) : undefined}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

function ProjectBoards({
  boards,
  adding,
  renderRow,
  onCreate,
  onCancel,
}: {
  readonly boards: readonly BoardSummary[];
  readonly adding: boolean;
  readonly renderRow: (board: BoardSummary) => ReactElement;
  readonly onCreate: (name: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <>
      <ul className="ws-boards">{boards.map(renderRow)}</ul>
      {adding && (
        <div className="ws-board" data-editing="">
          <SidebarNameInput label="Board name" onCommit={onCreate} onCancel={onCancel} />
        </div>
      )}
      {boards.length === 0 && !adding && <p className="ws-empty">No active boards</p>}
    </>
  );
}

export function ProjectSection({
  group,
  defaultCollapsed,
  filtering,
  editing,
  setEditing,
  openMenu,
  setOpenMenu,
  activeBoardId,
  unread,
  onSelect,
  onRenameProject,
  onDeleteProject,
  onCreateBoard,
  onRenameBoard,
  onSettle,
  onDeleteBoard,
}: ProjectSectionProps): ReactElement {
  const { project, active } = group;
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const collapsed = userCollapsed ?? defaultCollapsed;
  const addingBoard = isSidebarEditing(editing, "new-board", project.id);
  const effectiveCollapsed = filtering || addingBoard ? false : collapsed;
  const projectMenuOpen = isSidebarMenuOpen(openMenu, "project", project.id);
  const done = (): void => setEditing(null);
  const closeMenu = (): void => setOpenMenu(null);

  const row = (board: BoardSummary): ReactElement => {
    const isBoardMenuOpen = isSidebarMenuOpen(openMenu, "board", board.id);
    return (
      <BoardRow
        key={board.id}
        board={board}
        active={board.id === activeBoardId}
        unread={unread.has(board.id)}
        renaming={isSidebarEditing(editing, "rename-board", board.id)}
        menuOpen={isBoardMenuOpen}
        onToggleMenu={() => setOpenMenu(isBoardMenuOpen ? null : { kind: "board", id: board.id })}
        onCloseMenu={closeMenu}
        onSelect={onSelect}
        onRename={(id) => setEditing(id === null ? null : { kind: "rename-board", id })}
        onCommitRename={(id, name) => {
          done();
          onRenameBoard(id, name);
        }}
        onSettle={onSettle}
        onDelete={onDeleteBoard}
      />
    );
  };

  return (
    <section className="ws-project" data-project-id={project.id} data-menu-open={projectMenuOpen || undefined}>
      <ProjectHeader
        project={project}
        activeCount={active.length}
        collapsed={effectiveCollapsed}
        renaming={isSidebarEditing(editing, "rename-project", project.id)}
        menuOpen={projectMenuOpen}
        setEditing={setEditing}
        setOpenMenu={setOpenMenu}
        onToggle={() => setUserCollapsed(!collapsed)}
        onNewBoard={() => {
          closeMenu();
          setUserCollapsed(false);
          setEditing({ kind: "new-board", projectId: project.id });
        }}
        onRenameProject={onRenameProject}
        onDeleteProject={onDeleteProject}
      />
      {!effectiveCollapsed && (
        <ProjectBoards
          boards={active}
          adding={addingBoard}
          renderRow={row}
          onCreate={(name) => {
            done();
            onCreateBoard(project.id, name);
          }}
          onCancel={done}
        />
      )}
    </section>
  );
}
