import type { ReactElement } from "react";
import type { WorkspaceNav } from "../hooks/boardPanels";
import { Icon } from "../primitives/icons";
import type { ConnectionStatus } from "../types";
import { StatusBadge } from "./StatusBadge";

interface BoardBarProps {
  readonly boardId: string;
  readonly nav: WorkspaceNav;
  readonly status: ConnectionStatus;
}

export function BoardBar({ boardId, nav, status }: BoardBarProps): ReactElement {
  const board = nav.boards.find(({ id }) => id === boardId);
  return (
    <div className="board-bar">
      {board && (
        <nav aria-label="Breadcrumb">
          <span>{board.project}</span>
          <Icon name="next" size={12} />
          <span aria-current="page">{board.name}</span>
        </nav>
      )}
      <StatusBadge status={status} />
    </div>
  );
}
