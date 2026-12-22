import { useEffect, useState } from "react";
import type { CardProps, PropValues } from "../engine/cardProps";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";

interface InspectorProps {
  card: Card;
  room: number;
  spec: CardProps;
  client: DeskClient;
  preview: (values: PropValues) => void;
  onNotify: (message: string) => void;
  onApplied: () => void;
}

export function CardPropsPanel({ card, room, spec, client, preview, onNotify, onApplied }: InspectorProps) {
  const [draft, setDraft] = useState(spec.values);
  const [saving, setSaving] = useState(false);
  const dirty = spec.controls.some((c) => draft[c.key] !== spec.values[c.key]);

  useEffect(() => {
    const request = requestAnimationFrame(() => preview(draft));
    return () => cancelAnimationFrame(request);
  }, [draft, preview]);

  useEffect(() => () => preview(spec.values), [spec, preview]);

  async function apply() {
    setSaving(true);
    const ok = await client.applyCardProps(card, spec, draft);
    if (ok) onApplied();
    else setSaving(false);
    onNotify(ok ? "Saved card props" : "Couldn’t apply props. Check the current card revision and connection.");
  }

  return (
    <aside
      className="card-props"
      aria-label="Card props"
      style={{ width: Math.max(158, Math.min(234, room - 30)) }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <details open>
        <summary>Card props</summary>
        <fieldset disabled={saving}>
          {spec.controls.map((c) => {
            const value = draft[c.key];
            const change = (next: number | boolean | string) => setDraft((prev) => ({ ...prev, [c.key]: next }));
            return (
              <label key={c.key}>
                <span>{c.label}</span>
                {c.type === "range" ? (
                  <>
                    <output>{value}</output>
                    <input
                      type="range"
                      aria-label={c.label}
                      min={c.min}
                      max={c.max}
                      step={c.step ?? 1}
                      value={Number(value)}
                      onChange={(e) => change(e.currentTarget.valueAsNumber)}
                    />
                  </>
                ) : c.type === "toggle" ? (
                  <input
                    type="checkbox"
                    aria-label={c.label}
                    checked={Boolean(value)}
                    onChange={(e) => change(e.currentTarget.checked)}
                  />
                ) : (
                  <select aria-label={c.label} value={String(value)} onChange={(e) => change(e.currentTarget.value)}>
                    {c.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                )}
              </label>
            );
          })}
          <footer>
            <button onClick={() => setDraft(Object.fromEntries(spec.controls.map((c) => [c.key, c.default])))}>
              Reset
            </button>
            <button disabled={!dirty} onClick={() => setDraft(spec.values)}>
              Cancel
            </button>
            <button disabled={!dirty} onClick={apply}>
              {saving ? "Saving…" : "Apply"}
            </button>
          </footer>
        </fieldset>
      </details>
    </aside>
  );
}
