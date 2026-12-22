import { useEffect, useRef, useState, type ReactElement } from "react";
import { SIDEBAR_ROWS } from "./sidebarRowKeys";

const MAX_NAME = 80;

export function SidebarNameInput({
  initial = "",
  label,
  onCommit,
  onCancel,
}: {
  readonly initial?: string;
  readonly label: string;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const keyedRef = useRef(false);
  useEffect(() => {
    const row = inputRef.current?.parentElement;
    return () => {
      if (keyedRef.current && row?.isConnected) row.querySelector<HTMLElement>(SIDEBAR_ROWS)?.focus({ preventScroll: true });
    };
  }, []);
  const finish = (commit: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = value.trim();
    if (commit && name !== "" && name !== initial) onCommit(name);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      className="ws-input"
      autoFocus
      value={value}
      placeholder={label}
      aria-label={label}
      maxLength={MAX_NAME}
      spellCheck={false}
      onChange={(e) => setValue(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Enter" && e.key !== "Escape") return;
        // why: the row takes focus before this key finishes, so an unprevented Enter would press it too.
        e.preventDefault();
        keyedRef.current = true;
        finish(e.key === "Enter");
      }}
      onBlur={() => finish(true)}
    />
  );
}
