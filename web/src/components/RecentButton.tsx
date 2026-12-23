import type { ReactElement } from "react";
import { Icon } from "../primitives/icons";

export function RecentButton({ unreadCount, onOpen }: { readonly unreadCount: number; readonly onOpen: () => void }): ReactElement {
  return (
    <button type="button" className="ws-recent" title="Recent across boards" onClick={onOpen}>
      <Icon name="history" size={14} />
      <span>Recent</span>
      {unreadCount > 0 && <span className="ws-recent__count">{unreadCount} new</span>}
    </button>
  );
}
