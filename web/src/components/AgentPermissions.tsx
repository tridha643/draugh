import type { GrantPermissions } from "./agentGrants";

export function AgentPermissions({
  value,
  onChange,
  busy,
  requested,
}: {
  requested?: string[];
  value: GrantPermissions;
  onChange: (next: GrantPermissions) => void;
  busy: boolean;
}) {
  return (
    <div>
      <div className="account-actions" role="group" aria-label="Agent permissions">
        <label>
          <input type="checkbox" checked disabled /> Read (always)
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.write}
            disabled={busy || (!!requested && !requested.includes("write"))}
            onChange={(e) => onChange({ ...value, write: e.target.checked })}
          />{" "}
          Write
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.edit}
            disabled={busy || (!!requested && !requested.includes("edit"))}
            onChange={(e) => onChange({ ...value, edit: e.target.checked })}
          />{" "}
          Edit
        </label>
      </div>
      <p>Write creates cards and adds replies. Edit changes existing cards, notes, layouts and Board settings.</p>
    </div>
  );
}
