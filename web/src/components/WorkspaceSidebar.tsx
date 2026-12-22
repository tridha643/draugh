import { AccountButton } from "./LoginGate";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { DEFAULT_BOARD_SLUG, DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";
import { isEditableTarget, MOD_KEY } from "../hooks/canvasHelpers";
import { isNewBoardKey, settledBoards, type BoardSummary, type ProjectGroup } from "../engine/workspace";
import { Icon } from "./icons";
import type { IconName } from "../engine/iconPaths";
import { usePresence, useSwipeDismiss } from "./motion";
import { useRovingMenu } from "./useRovingMenu";

type Editing =
  | { readonly kind: "new-project" }
  | { readonly kind: "new-board"; readonly projectId: string }
  | { readonly kind: "rename-project"; readonly id: string }
  | { readonly kind: "rename-board"; readonly id: string };

type OpenMenu =
  | { readonly kind: "board"; readonly id: string }
  | { readonly kind: "project"; readonly id: string };

export interface WorkspaceSidebarProps {
  readonly groups: readonly ProjectGroup[];
  readonly activeBoardId: string;
  /** Background boards with agent activity the human has not opened yet. */
  readonly unread: ReadonlySet<string>;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (boardId: string) => void;
  readonly onCreateProject: (name: string) => void;
  readonly onRenameProject: (id: string, name: string) => void;
  readonly onDeleteProject: (id: string) => void;
  readonly onCreateBoard: (projectId: string, name: string) => void;
  readonly onRenameBoard: (id: string, name: string) => void;
  readonly onSettle: (id: string, settled: boolean) => void;
  readonly onDeleteBoard: (id: string) => void;
  /** Omit the Draugh wordmark when an embedding host brands the chrome. */
  readonly hideBrand?: boolean;
  readonly onOpenFeed: () => void;
}

const APPLE = MOD_KEY === "⌘";
const chord = (modifier: string, key: string): string => (APPLE ? `${modifier}${key}` : `${modifier === "⌘" ? "Ctrl" : "Alt"}+${key}`);
const TOGGLE_HINT = chord("⌘", "B");
const NEW_BOARD_HINT = chord("⌥", "N");
const TOGGLE_LABEL = `Toggle sidebar (${TOGGLE_HINT})`;
/** Rows the arrow keys visit: project headers, boards, and the Settled header. */
const FOCUS_ROWS = ".ws-project__toggle, .ws-board__open, .ws-settled__toggle";
const MAX_NAME = 80;

/** F2 on a focused row: rename its board, or its project when the row is a project header. */
const renameTarget = (row: HTMLElement): Editing | null => {
  const boardId = row.closest<HTMLElement>("[data-board-id]")?.dataset.boardId;
  if (boardId) return { kind: "rename-board", id: boardId };
  const projectId = row.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
  if (projectId && row.matches(".ws-project__toggle")) return { kind: "rename-project", id: projectId };
  return null;
};

/** The focused row a rail shortcut acts on, or null when focus is elsewhere or a modifier is held. */
const shortcutRow = (e: KeyboardEvent<HTMLElement>): HTMLElement | null =>
  e.target instanceof HTMLElement && e.target.matches(FOCUS_ROWS) && !e.altKey && !e.metaKey && !e.ctrlKey ? e.target : null;

/** Left / Right: a board row's Left jumps to its header; a header's arrows collapse or expand it. */
function stepRow(row: HTMLElement, key: "ArrowLeft" | "ArrowRight"): void {
  if (row.matches(".ws-board__open")) {
    if (key === "ArrowLeft") row.closest("section")?.querySelector<HTMLElement>(".ws-project__toggle, .ws-settled__toggle")?.focus();
    return;
  }
  const expanded = row.getAttribute("aria-expanded") === "true";
  const wantExpanded = key === "ArrowRight";
  if (expanded !== wantExpanded) row.click();
}

/** Up / Down move focus one row. */
const ROW_STEP = new Map<string, 1 | -1>([
  ["ArrowDown", 1],
  ["ArrowUp", -1],
]);

/** One-line name field: Enter (or blur) commits a changed, non-empty name; Escape cancels. */
function InlineName({
  initial = "",
  label,
  onCommit,
  onCancel,
}: {
  readonly initial?: string;
  readonly label: string;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const keyedRef = useRef(false);
  // The row takes the field's place, so Enter and Escape leave focus on it for the next key.
  useEffect(() => {
    const row = inputRef.current?.parentElement;
    return () => {
      if (keyedRef.current && row?.isConnected) row.querySelector<HTMLElement>(FOCUS_ROWS)?.focus({ preventScroll: true });
    };
  }, []);
  const finish = (commit: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = value.trim();
    if (commit && name !== "" && name !== initial) onCommit(name);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      className="ws-input"
      autoFocus
      value={value}
      placeholder={label}
      aria-label={label}
      maxLength={MAX_NAME}
      spellCheck={false}
      onChange={(e) => setValue(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Enter" && e.key !== "Escape") return;
        // The row takes focus before this key finishes, so an unprevented Enter would press it too.
        e.preventDefault();
        keyedRef.current = true;
        finish(e.key === "Enter");
      }}
      onBlur={() => finish(true)}
    />
  );
}

function RowButton({
  icon,
  label,
  onClick,
  disabled = false,
  expanded,
  className = "ws-icon-btn",
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly className?: string;
}): ReactElement {
  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={expanded !== undefined ? "menu" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

interface ActionMenuProps {
  readonly label: string;
  readonly settleAction?: { readonly settled: boolean; readonly onToggle: () => void };
  readonly onRename: () => void;
  readonly onDelete?: () => void;
  readonly onClose: () => void;
}

/** Compact floating menu with two-step delete confirmation so a single misclick never removes a board or project. */
function ActionMenu({ label, settleAction, onRename, onDelete, onClose }: ActionMenuProps): ReactElement {
  const [armedDelete, setArmedDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const onMenuKey = useRovingMenu(menuRef);
  // Closing drops focus to the page, so it goes back to the ⋯ button, or to the open board when Settle or Delete
  // took the row away. Rename has already moved it to its field.
  useEffect(() => {
    const opener = menuRef.current?.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const rail = menuRef.current?.closest("nav");
    return () => {
      if (document.activeElement !== document.body) return;
      const next = opener?.isConnected ? opener : (rail?.querySelector<HTMLElement>('.ws-board__open[aria-current="page"]') ?? rail?.querySelector<HTMLElement>(FOCUS_ROWS));
      next?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={menuRef}
      className="ws-menu"
      role="menu"
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else onMenuKey(e);
      }}
    >
      {settleAction && (
        <button
          type="button"
          className="ws-menu__item"
          role="menuitem"
          data-action={settleAction.settled ? "reopen" : "settle"}
          onClick={() => {
            onClose();
            settleAction.onToggle();
          }}
        >
          <Icon name={settleAction.settled ? "undo" : "check"} size={13} />
          <span>{settleAction.settled ? "Reopen board" : "Settle board"}</span>
        </button>
      )}
      <button
        type="button"
        className="ws-menu__item"
        role="menuitem"
        onClick={() => {
          onClose();
          onRename();
        }}
      >
        <Icon name="pen" size={13} />
        <span>Rename</span>
      </button>
      {onDelete && (
        <>
          <div className="ws-menu__sep" role="separator" />
          <button
            type="button"
            className="ws-menu__item ws-menu__item--danger"
            role="menuitem"
            data-armed={armedDelete || undefined}
            onClick={() => {
              if (!armedDelete) {
                setArmedDelete(true);
                return;
              }
              onClose();
              onDelete();
            }}
          >
            <Icon name="close" size={13} />
            <span>{armedDelete ? "Confirm delete" : "Delete"}</span>
          </button>
        </>
      )}
    </div>
  );
}

interface BoardRowProps {
  readonly board: BoardSummary;
  readonly projectLabel?: string;
  readonly active: boolean;
  readonly unread: boolean;
  readonly renaming: boolean;
  readonly menuOpen: boolean;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onSelect: (id: string) => void;
  readonly onRename: (id: string | null) => void;
  readonly onCommitRename: (id: string, name: string) => void;
  readonly onSettle: (id: string, settled: boolean) => void;
  readonly onDelete: (id: string) => void;
}

function BoardRow({
  board,
  projectLabel,
  active,
  unread,
  renaming,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onSelect,
  onRename,
  onCommitRename,
  onSettle,
  onDelete,
}: BoardRowProps): ReactElement {
  if (renaming) {
    return (
      <li className="ws-board" data-editing="">
        <InlineName
          initial={board.name}
          label="Board name"
          onCommit={(name) => onCommitRename(board.id, name)}
          onCancel={() => onRename(null)}
        />
      </li>
    );
  }
  const canDelete = board.id !== DEFAULT_BOARD_SLUG;
  return (
    <li
      className="ws-board"
      data-board-id={board.id}
      data-active={active || undefined}
      data-settled={board.settled || undefined}
      data-menu-open={menuOpen || undefined}
    >
      <button
        type="button"
        className="ws-board__open"
        title={board.name}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          onCloseMenu();
          onSelect(board.id);
        }}
        onDoubleClick={() => {
          onCloseMenu();
          onRename(board.id);
        }}
      >
        <span className="ws-board__label">
          {unread && <span className="ws-unread-dot" role="img" aria-label="New agent activity" />}
          <span className="ws-board__name">{board.name}</span>
          {projectLabel && <span className="ws-board__project">{projectLabel}</span>}
        </span>
      </button>
      <span className="ws-board__tail">
        <span className="ws-board__count" aria-label={`${board.cardCount} cards, ${board.openMarks} open marks`}>
          {board.cardCount}
          {board.openMarks > 0 && <span className="ws-board__marks">{board.openMarks}</span>}
        </span>
        <RowButton
          icon="more"
          label={`Actions for ${board.name}`}
          expanded={menuOpen}
          className="ws-icon-btn ws-board__more"
          onClick={onToggleMenu}
        />
      </span>
      {menuOpen && (
        <ActionMenu
          label={`Actions for ${board.name}`}
          settleAction={{ settled: board.settled, onToggle: () => onSettle(board.id, !board.settled) }}
          onRename={() => onRename(board.id)}
          onDelete={canDelete ? () => onDelete(board.id) : undefined}
          onClose={onCloseMenu}
        />
      )}
    </li>
  );
}

interface ProjectSectionProps
  extends Omit<WorkspaceSidebarProps, "groups" | "open" | "onToggle" | "onCreateProject" | "onOpenFeed"> {
  readonly group: ProjectGroup;
  readonly defaultCollapsed: boolean;
  readonly filtering: boolean;
  readonly editing: Editing | null;
  readonly setEditing: (next: Editing | null) => void;
  readonly openMenu: OpenMenu | null;
  readonly setOpenMenu: (next: OpenMenu | null) => void;
}

/** The project or board an edit is about: `id`, or `projectId` for a new board. */
const editTarget = (editing: Editing): string | undefined =>
  editing.kind === "new-project" ? undefined : editing.kind === "new-board" ? editing.projectId : editing.id;
const isEditing = (editing: Editing | null, kind: Editing["kind"], id: string): boolean =>
  editing !== null && editing.kind === kind && editTarget(editing) === id;
const isMenuOpen = (openMenu: OpenMenu | null, kind: OpenMenu["kind"], id: string): boolean =>
  openMenu !== null && openMenu.kind === kind && openMenu.id === id;

interface ProjectHeaderProps {
  readonly project: ProjectGroup["project"];
  readonly activeCount: number;
  readonly collapsed: boolean;
  readonly renaming: boolean;
  readonly menuOpen: boolean;
  readonly setEditing: (next: Editing | null) => void;
  readonly setOpenMenu: (next: OpenMenu | null) => void;
  readonly onToggle: () => void;
  readonly onNewBoard: () => void;
  readonly onRenameProject: (id: string, name: string) => void;
  readonly onDeleteProject: (id: string) => void;
}

/** A project's header row: collapse toggle, board count, ⋯ menu and New board, or its inline rename field. */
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
        <InlineName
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
        <span className="ws-chevron" data-collapsed={collapsed || undefined}>
          <Icon name="tuck" size={11} />
        </span>
        <span className="ws-project__name">{project.name}</span>
        {activeCount > 0 && <span className="ws-project__count">{activeCount}</span>}
      </button>
      <span className="ws-project__actions">
        <RowButton
          icon="more"
          label={`Actions for ${project.name}`}
          expanded={menuOpen}
          onClick={() => setOpenMenu(menuOpen ? null : { kind: "project", id: project.id })}
        />
        <RowButton
          icon="plus"
          label={`New board in ${project.name} (${NEW_BOARD_HINT})`}
          onClick={onNewBoard}
        />
      </span>
      {menuOpen && (
        <ActionMenu
          label={`Actions for ${project.name}`}
          onRename={() => setEditing({ kind: "rename-project", id: project.id })}
          onDelete={project.id !== DEFAULT_PROJECT_SLUG ? () => onDeleteProject(project.id) : undefined}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

/** An expanded project's active boards, its inline New board field, or its empty-state line. */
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
          <InlineName label="Board name" onCommit={onCreate} onCancel={onCancel} />
        </div>
      )}
      {boards.length === 0 && !adding && <p className="ws-empty">No active boards</p>}
    </>
  );
}

function ProjectSection({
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
  const addingBoard = isEditing(editing, "new-board", project.id);
  const effectiveCollapsed = filtering || addingBoard ? false : collapsed;
  const projectMenuOpen = isMenuOpen(openMenu, "project", project.id);
  const done = (): void => setEditing(null);
  const closeMenu = (): void => setOpenMenu(null);

  const row = (board: BoardSummary): ReactElement => {
    const isBoardMenuOpen = isMenuOpen(openMenu, "board", board.id);
    return (
      <BoardRow
        key={board.id}
        board={board}
        active={board.id === activeBoardId}
        unread={unread.has(board.id)}
        renaming={isEditing(editing, "rename-board", board.id)}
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
        renaming={isEditing(editing, "rename-project", project.id)}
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

/** Moves an empty Default project below projects with active boards so real workspaces lead the rail. */
function orderedGroups(groups: readonly ProjectGroup[]): readonly ProjectGroup[] {
  const hasNonDefaultActive = groups.some((g) => g.project.id !== DEFAULT_PROJECT_SLUG && g.active.length > 0);
  if (!hasNonDefaultActive) return groups;
  const primary: ProjectGroup[] = [];
  const trailing: ProjectGroup[] = [];
  for (const g of groups) {
    if (g.project.id === DEFAULT_PROJECT_SLUG && g.active.length === 0) trailing.push(g);
    else primary.push(g);
  }
  return [...primary, ...trailing];
}

function matchesQuery(query: string, boardName: string, projectName: string): boolean {
  return boardName.toLowerCase().includes(query) || projectName.toLowerCase().includes(query);
}

/** Left rail of projects and boards: live filter, active workspaces up top, settled archive below, and safe row menus. */
export const WorkspaceSidebar = memo(function WorkspaceSidebar(props: WorkspaceSidebarProps): ReactElement {
  const {
    groups,
    activeBoardId,
    unread,
    open,
    onToggle,
    onCreateProject,
    onSelect,
    onRenameBoard,
    onSettle,
    onDeleteBoard,
    onOpenFeed,
  } = props;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const [query, setQuery] = useState("");
  const trimmedQuery = query.trim().toLowerCase();
  const filtering = trimmedQuery.length > 0;

  const sortedGroups = useMemo(() => orderedGroups(groups), [groups]);
  const visibleGroups = useMemo(() => {
    if (!filtering) return sortedGroups;
    return sortedGroups
      .map((g) => ({
        ...g,
        active: g.active.filter((b) => matchesQuery(trimmedQuery, b.name, g.project.name)),
      }))
      .filter((g) => g.active.length > 0 || g.project.name.toLowerCase().includes(trimmedQuery));
  }, [sortedGroups, filtering, trimmedQuery]);

  const allSettled = useMemo(() => settledBoards(groups), [groups]);
  const visibleSettled = useMemo(
    () => (filtering ? allSettled.filter(({ board, projectName }) => matchesQuery(trimmedQuery, board.name, projectName)) : allSettled),
    [allSettled, filtering, trimmedQuery],
  );

  const [settledOpen, setSettledOpen] = useState(false);
  const activeIsSettled = allSettled.some(({ board }) => board.id === activeBoardId);
  useEffect(() => {
    if (activeIsSettled) setSettledOpen(true);
  }, [activeBoardId, activeIsSettled]);

  // Dismiss any open row menu when clicking outside the menu or closing the rail.
  useEffect(() => {
    if (!openMenu) return;
    if (!open) {
      setOpenMenu(null);
      return;
    }
    const dismiss = (e: PointerEvent): void => {
      const target = e.target as Element | null;
      if (!target?.closest(".ws-menu, .ws-board__more, .ws-project__actions")) setOpenMenu(null);
    };
    window.addEventListener("pointerdown", dismiss, true);
    return () => window.removeEventListener("pointerdown", dismiss, true);
  }, [openMenu, open]);

  const activeProjectId = groups.find((g) => [...g.active, ...g.settled].some((b) => b.id === activeBoardId))?.project.id ?? DEFAULT_PROJECT_SLUG;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!isNewBoardKey(e) || isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!open) onToggle();
      setOpenMenu(null);
      setQuery("");
      setEditing({ kind: "new-board", projectId: activeProjectId });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onToggle, activeProjectId]);

  const showProjectTag = groups.length > 1;
  const renamingBoard = editing?.kind === "rename-board" ? editing.id : null;
  const hasNonDefaultActive = groups.some((g) => g.project.id !== DEFAULT_PROJECT_SLUG && g.active.length > 0);
  const railShown = usePresence(open);
  const railRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const swipe = useSwipeDismiss(railRef, onToggle);
  const leaving = !open;

  const moveFocus = (delta: 1 | -1): void => {
    const container = scrollRef.current;
    if (!container) return;
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(FOCUS_ROWS)];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = current === -1 ? (delta > 0 ? 0 : buttons.length - 1) : (current + delta + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  /** Escape closes the open row menu, else clears the filter, else hands focus back to the canvas. */
  const dismissTop = (): void => {
    if (openMenu) setOpenMenu(null);
    else if (filtering) setQuery("");
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  /** F2 renames the row's board or project; Left / Right step it. True when the key was the row's. */
  const onRowKey = (e: KeyboardEvent<HTMLElement>, row: HTMLElement): boolean => {
    if (e.key === "F2") {
      const next = renameTarget(row);
      if (next) {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenu(null);
        setEditing(next);
      }
      return true;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return false;
    e.preventDefault();
    e.stopPropagation();
    stepRow(row, e.key);
    return true;
  };

  const onRailKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      dismissTop();
      return;
    }
    if (editing) return;
    const row = shortcutRow(e);
    if (row && onRowKey(e, row)) return;
    const delta = ROW_STEP.get(e.key);
    if (delta === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    moveFocus(delta);
  };

  const toggle = (
    <button
      type="button"
      className="ws-toggle"
      data-sidebar-toggle=""
      title={TOGGLE_LABEL}
      aria-label={unread.size > 0 ? `${TOGGLE_LABEL}, ${unread.size} boards with new activity` : TOGGLE_LABEL}
      aria-expanded={false}
      onClick={onToggle}
    >
      <Icon name="sidebar" size={16} />
      {unread.size > 0 && <span className="ws-unread-dot ws-toggle__dot" aria-hidden="true" />}
    </button>
  );
  if (!railShown) return toggle;
  const effectiveSettledOpen = filtering ? visibleSettled.length > 0 : settledOpen;
  const noMatches = filtering && visibleGroups.length === 0 && visibleSettled.length === 0;

  return (
    <>
      {leaving && toggle}
      <div
        className="ws-scrim"
        aria-hidden="true"
        data-leaving={leaving || undefined}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onToggle}
      />
      <nav
        ref={railRef}
        className="ws-rail"
        data-toolbar-avoid=""
        data-leaving={leaving || undefined}
        inert={leaving}
        aria-label="Projects and boards"
        onKeyDown={onRailKeyDown}
        {...swipe}
        onPointerDown={(e) => {
          e.stopPropagation();
          swipe.onPointerDown(e);
        }}
      >
        <header className="ws-head">
          {!props.hideBrand && <span className="ws-brand">Draugh</span>}
          <RowButton icon="history" label="Recent across boards" onClick={onOpenFeed} />
          <button
            type="button"
            className="ws-icon-btn"
            data-sidebar-toggle=""
            title={TOGGLE_LABEL}
            aria-label={TOGGLE_LABEL}
            aria-expanded
            onClick={onToggle}
          >
            <Icon name="sidebar" size={14} />
          </button>
        </header>

        <div className="ws-search">
          <span className="ws-search__icon" aria-hidden="true">
            <Icon name="search" size={13} />
          </span>
          <input
            type="search"
            className="ws-search__input"
            value={query}
            placeholder="Filter boards…"
            aria-label="Filter boards"
            spellCheck={false}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Escape") e.stopPropagation();
            }}
          />
          {filtering && (
            <button
              type="button"
              className="ws-search__clear"
              aria-label="Clear filter"
              onClick={() => setQuery("")}
            >
              <Icon name="close" size={11} />
            </button>
          )}
        </div>

        <div ref={scrollRef} className="ws-scroll">
          {editing?.kind === "new-project" && (
            <div className="ws-project__row" data-editing="">
              <InlineName
                label="Project name"
                onCommit={(name) => {
                  setEditing(null);
                  onCreateProject(name);
                }}
                onCancel={() => setEditing(null)}
              />
            </div>
          )}
          {visibleGroups.map((group) => (
            <ProjectSection
              key={group.project.id}
              {...props}
              group={group}
              defaultCollapsed={group.project.id === DEFAULT_PROJECT_SLUG && group.active.length === 0 && hasNonDefaultActive}
              filtering={filtering}
              editing={editing}
              setEditing={setEditing}
              openMenu={openMenu}
              setOpenMenu={setOpenMenu}
            />
          ))}
          {visibleSettled.length > 0 && (
            <section className="ws-settled" data-settled-section="">
              <button
                type="button"
                className="ws-settled__toggle"
                aria-expanded={effectiveSettledOpen}
                onClick={() => setSettledOpen((o) => !o)}
              >
                <span className="ws-chevron" data-collapsed={!effectiveSettledOpen || undefined}>
                  <Icon name="tuck" size={11} />
                </span>
                <span className="ws-settled__label">Settled</span>
                <span className="ws-project__count">{visibleSettled.length}</span>
              </button>
              {effectiveSettledOpen && (
                <ul className="ws-boards">
                  {visibleSettled.map(({ board, projectName }) => {
                    const isBoardMenuOpen = openMenu?.kind === "board" && openMenu.id === board.id;
                    return (
                      <BoardRow
                        key={board.id}
                        board={board}
                        projectLabel={showProjectTag ? projectName : undefined}
                        active={board.id === activeBoardId}
                        unread={unread.has(board.id)}
                        renaming={renamingBoard === board.id}
                        menuOpen={isBoardMenuOpen}
                        onToggleMenu={() => setOpenMenu(isBoardMenuOpen ? null : { kind: "board", id: board.id })}
                        onCloseMenu={() => setOpenMenu(null)}
                        onSelect={onSelect}
                        onRename={(id) => setEditing(id === null ? null : { kind: "rename-board", id })}
                        onCommitRename={(id, name) => {
                          setEditing(null);
                          onRenameBoard(id, name);
                        }}
                        onSettle={onSettle}
                        onDelete={onDeleteBoard}
                      />
                    );
                  })}
                </ul>
              )}
            </section>
          )}
          {noMatches && <p className="ws-empty ws-empty--filter">No boards match “{query.trim()}”</p>}
        </div>

        <footer className="ws-foot">
          <button
            type="button"
            className="ws-foot__new"
            onClick={() => {
              setOpenMenu(null);
              setEditing({ kind: "new-project" });
            }}
          >
            <Icon name="plus" size={13} />
            <span>New project</span>
          </button>
          <kbd className="ws-foot__kbd" aria-hidden="true">{TOGGLE_HINT}</kbd>
        </footer>
        <AccountButton />
      </nav>
    </>
  );
});
