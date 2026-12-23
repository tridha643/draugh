import type { ReactElement } from "react";
import type { settledBoards } from "../engine/workspace";
import { Icon } from "../primitives/icons";
import { type BoardListProps, BoardRow } from "./BoardRow";
import type { SidebarEdit, SidebarMenu } from "./sidebarEdit";

interface SettledBoardsProps extends BoardListProps {
  readonly boards: ReturnType<typeof settledBoards>;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly showProjectTag: boolean;
  readonly editing: SidebarEdit | null;
  readonly setEditing: (next: SidebarEdit | null) => void;
  readonly openMenu: SidebarMenu | null;
  readonly setOpenMenu: (next: SidebarMenu | null) => void;
}

export function SettledBoards({
  boards,
  open,
  onToggleOpen,
  showProjectTag,
  editing,
  setEditing,
  openMenu,
  setOpenMenu,
  activeBoardId,
  unread,
  onSelect,
  onRenameBoard,
  onSettle,
  onDeleteBoard,
}: SettledBoardsProps): ReactElement {
  const renamingBoard = editing?.kind === "rename-board" ? editing.id : null;
  return (
    <section className="ws-settled" data-settled-section="">
      <button
        type="button"
        className="ws-settled__toggle"
        aria-expanded={open}
        onClick={onToggleOpen}
      >
        <span className="ws-settled__label">Settled</span>
        <span className="ws-chevron" data-collapsed={!open || undefined}>
          <Icon name="play" size={8} filled />
        </span>
        <span className="ws-project__count">{boards.length}</span>
      </button>
      {open && (
        <ul className="ws-boards">
          {boards.map(({ board, projectName }) => {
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
  );
}
