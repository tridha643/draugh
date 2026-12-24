import type { ReactElement } from "react";
import type { ConnectionStatus } from "../types";
import { NO_ACCESS_TEXT } from "../engine/chrome";

const STATUS_LABELS: Record<ConnectionStatus, string> = {
  live: "Live — synced with Draugh",
  connecting: "Connecting to Draugh…",
  reconnecting: "Reconnecting to Draugh…",
  offline: "Offline — local sample board",
  denied: NO_ACCESS_TEXT,
};
const STATUS_WORDS: Record<ConnectionStatus, string> = { live: "Live", connecting: "Connecting", reconnecting: "Retrying", offline: "Offline", denied: "No access" };

export function StatusBadge({ status }: { readonly status: ConnectionStatus }): ReactElement {
  return (
    <span className="status" data-status={status} title={STATUS_LABELS[status]} role="status" aria-label={STATUS_LABELS[status]}>
      <span className={`status-dot status-dot--${status}`} />
      {STATUS_WORDS[status]}
    </span>
  );
}
