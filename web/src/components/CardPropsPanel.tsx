import { useEffect, useState, type CSSProperties, type InputHTMLAttributes, type ReactElement } from "react";
import {
  defaultValues,
  fitsControl,
  MAX_CONTROLS,
  misfitKeys,
  resolveValues,
  type CardProps,
  type Control,
  type PropValues,
} from "../../../src/domain/card-props";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";

interface InspectorProps {
  card: Card;
  room: number;
  spec: CardProps;
  instances: number;
  client: DeskClient;
  preview: (values: PropValues) => void;
  onNotify: (message: string) => void;
  onApplied: () => void;
}

type PropValue = PropValues[string];

interface FieldProps {
  readonly control: Control;
  readonly value: PropValue;
  readonly onChange: (next: PropValue) => void;
}

const sameValues = (a: PropValues, b: PropValues): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

function TypedField({ control, value, onChange, read, ...input }: FieldProps & {
  readonly read: (text: string) => PropValue;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">): ReactElement {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      {...input}
      value={text ?? String(value)}
      onBlur={() => setText(null)}
      onChange={(e) => {
        const typed = e.currentTarget.value;
        setText(typed);
        if (typed.trim() && fitsControl(control, read(typed))) onChange(read(typed));
      }}
    />
  );
}

const readHex = (text: string): string => `#${text.trim().replace(/^#/, "")}`;

function ControlField({ control, value, onChange }: FieldProps): ReactElement {
  switch (control.type) {
    case "range": {
      const { min, max, step = 1 } = control;
      const bounds = { min, max, step };
      return (
        <>
          <TypedField control={control} value={value} onChange={onChange} read={Number} type="number" aria-label={`${control.label} value`} {...bounds} />
          <input type="range" aria-label={control.label} {...bounds} value={Number(value)} onChange={(e) => onChange(e.currentTarget.valueAsNumber)} />
        </>
      );
    }
    case "color":
      return (
        <span className="card-props__color">
          <input type="color" aria-label={control.label} value={String(value).toLowerCase()} onChange={(e) => onChange(e.currentTarget.value)} />
          <TypedField control={control} value={value} onChange={onChange} read={readHex} aria-label={`${control.label} hex`} spellCheck={false} maxLength={7} />
        </span>
      );
    case "toggle":
      return <input type="checkbox" role="switch" aria-label={control.label} checked={Boolean(value)} onChange={(e) => onChange(e.currentTarget.checked)} />;
    case "select":
      return (
        <select aria-label={control.label} value={String(value)} onChange={(e) => onChange(e.currentTarget.value)}>
          {control.options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      );
  }
}

interface RowProps extends FieldProps {
  readonly own: boolean;
  readonly onFollow: () => void;
}

function ControlRow({ own, onFollow, ...field }: RowProps): ReactElement {
  const { label, type } = field.control;
  return (
    <label data-type={type} data-own={own || undefined}>
      <span>{label}</span>
      {own && (
        <button type="button" aria-label={`Reset ${label} to main`} title="Reset to main" onClick={onFollow}>
          ↺
        </button>
      )}
      <ControlField {...field} />
    </label>
  );
}

function Heading({ title, spec, instances, own }: { title: string; spec: CardProps; instances: number; own: number }): ReactElement {
  if (spec.component) return <summary>{spec.component.title}<small>Instance · {own ? plural(own, "own value") : "follows main"}</small></summary>;
  if (instances) return <summary>{title}<small>Main component · {plural(instances, "instance")}</small></summary>;
  return <summary>Card props</summary>;
}

function Misfits({ keys, full, onClear }: { keys: readonly string[]; full: boolean; onClear: () => void }): ReactElement | null {
  if (keys.length === 0) return null;
  return (
    <p>
      The main component no longer accepts the saved {keys.join(", ")}.{full && ` An instance holds ${MAX_CONTROLS} values, so clear these to save.`}{" "}
      <button type="button" onClick={onClear}>Clear old values</button>
    </p>
  );
}

function usePreview(values: PropValues, spec: CardProps, preview: (values: PropValues) => void): void {
  const shown = JSON.stringify(values);
  useEffect(() => {
    const request = requestAnimationFrame(() => preview(JSON.parse(shown) as PropValues));
    return () => cancelAnimationFrame(request);
  }, [shown, preview]);
  useEffect(() => () => preview(spec.values), [spec, preview]);
}

export function CardPropsPanel({ card, room, spec, instances, client, preview, onNotify, onApplied }: InspectorProps) {
  const { controls, component } = spec;
  const base = component?.values ?? defaultValues(controls);
  const saved = component?.overrides ?? spec.values;
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const values = resolveValues(controls, base, draft);
  const next = component ? draft : values;
  const unchanged = sameValues(next, saved);
  const misfits = misfitKeys(controls, draft);
  const full = Object.keys(next).length > MAX_CONTROLS;
  usePreview(values, spec, preview);

  async function save(write: Promise<boolean>, done: string) {
    setSaving(true);
    const ok = await write;
    if (ok) onApplied();
    else setSaving(false);
    onNotify(ok ? done : "Couldn’t apply props. Check the current card revision and connection.");
  }
  const apply = () =>
    save(client.applyCardProps(card, spec, next), instances ? `Saved. ${plural(instances, "instance")} updated` : "Saved card props");

  return (
    <aside
      className="card-props"
      aria-label="Card props"
      style={{ "--props-w": `${Math.max(158, Math.min(264, room - 30))}px` } as CSSProperties}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <details open={!matchMedia("(max-width: 640px)").matches}>
        <Heading title={card.title} spec={spec} instances={instances} own={Object.keys(draft).length - misfits.length} />
        <fieldset disabled={saving}>
          <Misfits
            keys={misfits}
            full={full}
            onClear={() => setDraft(Object.fromEntries(Object.entries(draft).filter(([key]) => !misfits.includes(key))))}
          />
          {controls.map((c) => (
            <ControlRow
              key={c.key}
              control={c}
              value={values[c.key] ?? c.default}
              own={component !== undefined && fitsControl(c, draft[c.key])}
              onChange={(value) => setDraft((prev) => ({ ...prev, [c.key]: value }))}
              onFollow={() => setDraft(({ [c.key]: _own, ...rest }) => rest)}
            />
          ))}
          <footer>
            <button onClick={() => setDraft({})}>Reset</button>
            {component && (
              <button onClick={() => save(client.detachInstance(card, component, values), `Detached from ${component.title}. Card history can bring the link back`)}>
                Detach
              </button>
            )}
            <button disabled={unchanged} onClick={() => setDraft(saved)}>
              Cancel
            </button>
            <button disabled={unchanged || full} onClick={apply}>
              {saving ? "Saving…" : "Apply"}
            </button>
          </footer>
        </fieldset>
      </details>
    </aside>
  );
}
