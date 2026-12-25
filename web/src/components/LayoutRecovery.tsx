import { useMemo, useState } from "react";
import { writeClipboard } from "../engine/clipboard";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { LayoutNotice } from "../engine/server-sync/layoutJournal";
import { readLayout } from "../engine/server-sync/layoutRecord";
import { resolveLayout } from "../engine/server-sync/layoutRecovery";

interface Props {
  client: DeskClient;
  record: NonNullable<LayoutNotice>;
  seq: number;
  refresh: () => Promise<void>;
  notify: (text: string) => void;
}

export function LayoutRecovery({ client, record, seq, refresh, notify }: Props) {
  const [busy, setBusy] = useState(false);
  const data = useMemo(() => typeof record === "string" ? null : readLayout(record.raw), [record]);
  if (record === "account-changed") return (
    <div className="conn-pill layout-recovery" role="status">
      You’re signed in as someone else. Reload to edit this Board.
      <button onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
  if (record === "unavailable") return (
    <div className="conn-pill layout-recovery" role="status">Can’t back up this layout. Keep this tab open until it saves.</div>
  );
  const message = !data ? "Can’t read this unsaved layout."
    : data.seq !== seq ? "The Board changed. Copy your unsaved layout to keep it."
    : "This tab has unsaved layout changes.";
  const resolve = async (action: "retry" | "discard") => {
    if (action === "discard" && !window.confirm("Discard this unsaved layout? The saved Board won’t change.")) return;
    setBusy(true);
    const ok = await resolveLayout(client, record, action);
    if (action === "retry") await refresh();
    setBusy(false);
    notify(ok ? action === "retry" ? "Layout saved" : "Unsaved layout discarded" : "Couldn’t finish. Check your connection and try again.");
  };
  return (
    <div className="conn-pill layout-recovery" onPointerDown={(event) => event.stopPropagation()}>
      <span role="status">{message}</span>
      {data?.seq === seq && <button disabled={busy} onClick={() => void resolve("retry")}>Retry</button>}
      <button disabled={busy} onClick={(event) => void writeClipboard(record.raw, event.currentTarget).then(
        (ok) => notify(ok ? "Copied layout as JSON" : "Couldn’t copy layout"),
      )}>Copy layout</button>
      <button disabled={busy} onClick={() => void resolve("discard")}>Discard</button>
    </div>
  );
}
