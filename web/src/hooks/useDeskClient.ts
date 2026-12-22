import { useMemo } from "react";
import { DeskClient } from "../engine/server-sync/deskClient";
import { activeHost } from "../host";

export function useDeskClient(boardId: string): DeskClient {
  return useMemo(() => {
    const next = new DeskClient(undefined, boardId);
    next.readonly = activeHost().readonly === true;
    return next;
  }, [boardId]);
}
