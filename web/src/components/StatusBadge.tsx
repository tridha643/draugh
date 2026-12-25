import { lazy, Suspense, useSyncExternalStore, type ReactElement } from "react";
import type { BoardHudProps } from "./boardHudProps";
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

const LayoutRecovery = lazy(() => import("./LayoutRecovery").then((mod) => ({ default: mod.LayoutRecovery })));

export function ConnectionPill({ state, chrome, onNotify }: Pick<BoardHudProps, "state" | "chrome" | "onNotify">) {
  const layout = state.client.layout;
  const recovery = useSyncExternalStore(layout.subscribe, layout.snapshot);
  if (recovery === "account-changed" || (recovery && !state.readonly && state.status !== "denied")) return (
    <Suspense fallback={null}>
      <LayoutRecovery client={state.client} record={recovery} seq={state.board.seq} refresh={state.refresh} notify={onNotify} />
    </Suspense>
  );
  return chrome.notice && (
    <div className="conn-pill" role="status" data-tone={chrome.notice.tone} data-conn-pill="">
      <span className="conn-pill__dot" aria-hidden="true" />
      {chrome.notice.text}
    </div>
  );
}
