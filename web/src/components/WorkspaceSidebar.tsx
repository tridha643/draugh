import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { DEFAULT_BOARD_ID } from "../engine/boardSync";
import { DEFAULT_PROJECT_ID, settledBoards, type BoardSummary, type ProjectGroup } from "../engine/workspace";
import { Icon, type IconName } from "./icons";
import { usePresence, useSwipeDismiss } from "./motion";

type Editing =
  | { readonly kind: "new-project" }
  | { readonly kind: "new-board"; readonly projectId: string }
  | { readonly kind: "rename-project"; readonly id: string }
  | { readonly kind: "rename-board"; readonly id: string };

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

const TOGGLE_LABEL = "Toggle sidebar (⌘B)";
const MAX_NAME = 80;

/** One-line name field: Enter (or blur) commits a changed, non-empty name; Escape cancels. */
function InlineName({ initial = "", label, onCommit, onCancel }: { readonly initial?: string; readonly label: string; readonly onCommit: (name: string) => void; readonly onCancel: () => void }): ReactElement {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const finish = (commit: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = value.trim();
    if (commit && name !== "" && name !== initial) onCommit(name);
    else onCancel();
  };
  return (
    <input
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
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
    />
  );
}

function RowButton({ icon, label, onClick, disabled = false }: { readonly icon: IconName; readonly label: string; readonly onClick: () => void; readonly disabled?: boolean }): ReactElement {
  return (
    <button type="button" className="ws-icon-btn" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={14} />
    </button>
  );
}

interface BoardRowProps {
  readonly board: BoardSummary;
  readonly projectLabel?: string;
  readonly active: boolean;
  readonly unread: boolean;
  readonly renaming: boolean;
  readonly onSelect: (id: string) => void;
  readonly onRename: (id: string | null) => void;
  readonly onCommitRename: (id: string, name: string) => void;
  readonly onSettle: (id: string, settled: boolean) => void;
  readonly onDelete: (id: string) => void;
}

function BoardRow({ board, projectLabel, active, unread, renaming, onSelect, onRename, onCommitRename, onSettle, onDelete }: BoardRowProps): ReactElement {
  if (renaming) {
    return (
      <li className="ws-board" data-editing="">
        <InlineName initial={board.name} label="Board name" onCommit={(name) => onCommitRename(board.id, name)} onCancel={() => onRename(null)} />
      </li>
    );
  }
  return (
    <li className="ws-board" data-board-id={board.id} data-active={active || undefined} data-settled={board.settled || undefined}>
      <button type="button" className="ws-board__open" aria-current={active ? "page" : undefined} onClick={() => onSelect(board.id)} onDoubleClick={() => onRename(board.id)}>
        <span className="ws-board__label">
          <span className="ws-board__name">
            {unread && <span className="ws-unread-dot" role="img" aria-label="New agent activity" />}
            {board.name}
          </span>
          {projectLabel && <span className="ws-board__project">{projectLabel}</span>}
        </span>
        <span className="ws-board__count" aria-label={`${board.cardCount} cards, ${board.openMarks} open marks`}>
          {board.cardCount}
          {board.openMarks > 0 && <span className="ws-board__marks">{board.openMarks}</span>}
        </span>
      </button>
      <span className="ws-board__actions">
        {board.settled ? (
          <button type="button" className="ws-text-btn" data-action="reopen" onClick={() => onSettle(board.id, false)}>
            Reopen
          </button>
        ) : (
          <button type="button" className="ws-text-btn" data-action="settle" onClick={() => onSettle(board.id, true)}>
            Settle
          </button>
        )}
        <RowButton icon="pen" label={`Rename ${board.name}`} onClick={() => onRename(board.id)} />
        {board.id !== DEFAULT_BOARD_ID && <RowButton icon="close" label={`Delete ${board.name}`} onClick={() => onDelete(board.id)} />}
      </span>
    </li>
  );
}

interface ProjectSectionProps extends Omit<WorkspaceSidebarProps, "groups" | "open" | "onToggle" | "onCreateProject" | "onOpenFeed"> {
  readonly group: ProjectGroup;
  readonly editing: Editing | null;
  readonly setEditing: (next: Editing | null) => void;
}

function ProjectSection({ group, editing, setEditing, activeBoardId, unread, onSelect, onRenameProject, onDeleteProject, onCreateBoard, onRenameBoard, onSettle, onDeleteBoard }: ProjectSectionProps): ReactElement {
  const { project, active } = group;
  const [collapsed, setCollapsed] = useState(false);
  const renamingProject = editing?.kind === "rename-project" && editing.id === project.id;
  const addingBoard = editing?.kind === "new-board" && editing.projectId === project.id;
  const renamingBoard = editing?.kind === "rename-board" ? editing.id : null;
  const done = (): void => setEditing(null);
  const row = (board: BoardSummary): ReactElement => (
    <BoardRow
      key={board.id}
      board={board}
      active={board.id === activeBoardId}
      unread={unread.has(board.id)}
      renaming={renamingBoard === board.id}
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
  return (
    <section className="ws-project" data-project-id={project.id}>
      {renamingProject ? (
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
      ) : (
        <div className="ws-project__row">
          <button type="button" className="ws-project__toggle" aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)} onDoubleClick={() => setEditing({ kind: "rename-project", id: project.id })}>
            <span className="ws-chevron" data-collapsed={collapsed || undefined}>
              <Icon name="tuck" size={12} />
            </span>
            <span className="ws-project__name">{project.name}</span>
          </button>
          <span className="ws-project__actions">
            <RowButton icon="pen" label={`Rename ${project.name}`} onClick={() => setEditing({ kind: "rename-project", id: project.id })} />
            <RowButton icon="close" label={`Delete ${project.name}`} disabled={project.id === DEFAULT_PROJECT_ID} onClick={() => onDeleteProject(project.id)} />
          </span>
          <RowButton
            icon="plus"
            label={`New board in ${project.name}`}
            onClick={() => {
              setCollapsed(false);
              setEditing({ kind: "new-board", projectId: project.id });
            }}
          />
        </div>
      )}
      {!collapsed && (
        <>
          <ul className="ws-boards">{active.map(row)}</ul>
          {addingBoard && (
            <div className="ws-board" data-editing="">
              <InlineName
                label="Board name"
                onCommit={(name) => {
                  done();
                  onCreateBoard(project.id, name);
                }}
                onCancel={done}
              />
            </div>
          )}
          {active.length === 0 && !addingBoard && <p className="ws-empty">No active boards</p>}
        </>
      )}
    </section>
  );
}

/** Left rail of projects and boards: active boards by project up top, every settled board across all projects in one `Settled (N)` section below. */
export const WorkspaceSidebar = memo(function WorkspaceSidebar(props: WorkspaceSidebarProps): ReactElement {
  const { groups, activeBoardId, unread, open, onToggle, onCreateProject, onSelect, onRenameBoard, onSettle, onDeleteBoard, onOpenFeed } = props;
  const [editing, setEditing] = useState<Editing | null>(null);
  const allSettled = useMemo(() => settledBoards(groups), [groups]);
  const [settledOpen, setSettledOpen] = useState(false);
  const activeIsSettled = allSettled.some(({ board }) => board.id === activeBoardId);
  useEffect(() => {
    if (activeIsSettled) setSettledOpen(true);
  }, [activeBoardId, activeIsSettled]);
  const showProjectTag = groups.length > 1;
  const renamingBoard = editing?.kind === "rename-board" ? editing.id : null;
  // The rail stays mounted through its exit; a narrow-screen swipe or flick to the left dismisses it.
  const railShown = usePresence(open);
  const railRef = useRef<HTMLElement>(null);
  const swipe = useSwipeDismiss(railRef, onToggle);
  const leaving = !open;
  const toggle = (
    <button type="button" className="ws-toggle" data-sidebar-toggle="" title={TOGGLE_LABEL} aria-label={unread.size > 0 ? `${TOGGLE_LABEL}, ${unread.size} boards with new activity` : TOGGLE_LABEL} aria-expanded={false} onClick={onToggle}>
      <Icon name="sidebar" size={16} />
      {unread.size > 0 && <span className="ws-unread-dot ws-toggle__dot" aria-hidden="true" />}
    </button>
  );
  if (!railShown) return toggle;
  return (
    <>
      {leaving && toggle}
      <div className="ws-scrim" aria-hidden="true" data-leaving={leaving || undefined} onPointerDown={(e) => e.stopPropagation()} onClick={onToggle} />
      <nav
        ref={railRef}
        className="ws-rail"
        data-toolbar-avoid=""
        data-leaving={leaving || undefined}
        inert={leaving}
        aria-label="Projects and boards"
        {...swipe}
        onPointerDown={(e) => {
          e.stopPropagation();
          swipe.onPointerDown(e);
        }}
      >
      <header className="ws-head">
        {!props.hideBrand && <span className="ws-brand">Draugh</span>}
        <RowButton icon="history" label="Recent across boards" onClick={onOpenFeed} />
        <RowButton icon="plus" label="New project" onClick={() => setEditing({ kind: "new-project" })} />
        <button type="button" className="ws-icon-btn" data-sidebar-toggle="" title={TOGGLE_LABEL} aria-label={TOGGLE_LABEL} aria-expanded onClick={onToggle}>
          <Icon name="sidebar" size={14} />
        </button>
      </header>
      <div className="ws-scroll">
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
        {groups.map((group) => (
          <ProjectSection key={group.project.id} {...props} group={group} editing={editing} setEditing={setEditing} />
        ))}
        {allSettled.length > 0 && (
          <section className="ws-settled" data-settled-section="">
            <button type="button" className="ws-settled__toggle" aria-expanded={settledOpen} onClick={() => setSettledOpen((o) => !o)}>
              <span className="ws-chevron" data-collapsed={!settledOpen || undefined}>
                <Icon name="tuck" size={12} />
              </span>
              Settled ({allSettled.length})
            </button>
            {settledOpen && (
              <ul className="ws-boards">
                {allSettled.map(({ board, projectName }) => (
                  <BoardRow
                    key={board.id}
                    board={board}
                    projectLabel={showProjectTag ? projectName : undefined}
                    active={board.id === activeBoardId}
                    unread={unread.has(board.id)}
                    renaming={renamingBoard === board.id}
                    onSelect={onSelect}
                    onRename={(id) => setEditing(id === null ? null : { kind: "rename-board", id })}
                    onCommitRename={(id, name) => {
                      setEditing(null);
                      onRenameBoard(id, name);
                    }}
                    onSettle={onSettle}
                    onDelete={onDeleteBoard}
                  />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </nav>
    </>
  );
});
