import type { ReactElement } from "react";
import { DEFAULT_BOARD_SLUG } from "../../../src/domain/identifiers";
import type { BoardSummary } from "../engine/workspace";
import { SidebarIconButton, SidebarActionMenu } from "./SidebarActionMenu";
import { SidebarNameInput } from "./SidebarNameInput";

export interface BoardListProps {
  readonly activeBoardId: string;
  readonly unread: ReadonlySet<string>;
  readonly onSelect: (boardId: string) => void;
  readonly onRenameBoard: (id: string, name: string) => void;
  readonly onSettle: (id: string, settled: boolean) => void;
  readonly onDeleteBoard: (id: string) => void;
}

function BoardRowLabel({ board, projectLabel, unread }: Pick<BoardRowProps, "board" | "projectLabel" | "unread">): ReactElement {
  return (
    <span className="ws-board__label">
      {unread && <span className="ws-unread-dot" role="img" aria-label="New agent activity" />}
      <span className="ws-board__name">{board.name}</span>
      {projectLabel && <span className="ws-board__project">{projectLabel}</span>}
    </span>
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

export function BoardRow({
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
        <SidebarNameInput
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
        <BoardRowLabel board={board} projectLabel={projectLabel} unread={unread} />
      </button>
      <span className="ws-board__tail">
        <span className="ws-board__count" aria-label={`${board.cardCount} cards, ${board.openMarks} open marks`}>
          {board.cardCount}
          {board.openMarks > 0 && <span className="ws-board__marks">{board.openMarks}</span>}
        </span>
        <SidebarIconButton
          icon="more"
          label={`Actions for ${board.name}`}
          expanded={menuOpen}
          className="ws-icon-btn ws-board__more"
          onClick={onToggleMenu}
        />
      </span>
      {menuOpen && (
        <SidebarActionMenu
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
