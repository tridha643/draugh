import { useMemo, useState, type ReactElement, type Ref } from "react";
import { shortcutFrames } from "../engine/frameShortcut";
import type { CanvasFrame } from "../types";
import { Icon } from "./icons";

interface FrameShortcutProps {
  readonly boardId: string;
  readonly frames: readonly CanvasFrame[];
  readonly targetRef: Ref<HTMLLabelElement>;
}

export function FrameShortcut({ boardId, frames, targetRef }: FrameShortcutProps): ReactElement | null {
  const key = `draugh:frame-shortcut:${boardId}`;
  const [id, setId] = useState(() => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });
  const choices = useMemo(() => shortcutFrames(frames), [frames]);
  const pinned = choices.find((frame) => frame.id === id);
  if (!choices.length) return null;

  return (
    <label
      className="frame-shortcut"
      ref={pinned ? targetRef : null}
      data-frame-shortcut={pinned?.id}
      title={
        pinned
          ? `Drop cards or shapes into ${pinned.name}. Click to change or unpin.`
          : "Pin a frame to move cards and shapes there without panning"
      }
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (!event.metaKey && !event.ctrlKey && event.key !== "Escape") event.stopPropagation();
      }}
    >
      <span className="frame-shortcut__pin"><Icon name="pin" size={17} filled={!!pinned} /></span>
      <span>
        {pinned && <small>Drop here</small>}
        <span className="frame-shortcut__name">{pinned?.name ?? "Pin frame"}</span>
      </span>
      <Icon name="tuck" size={14} />
      <select
        aria-label="Pin frame as drop target"
        value={pinned?.id ?? ""}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setId(next);
          try {
            if (next) localStorage.setItem(key, next);
            else localStorage.removeItem(key);
          } catch {
            // The pin still works for this session when storage is unavailable.
          }
        }}
      >
        <option value="">{pinned ? "Unpin frame" : "Pin frame"}</option>
        {choices.map((frame) => (
          <option key={frame.id} value={frame.id}>
            {frame.name}
          </option>
        ))}
      </select>
    </label>
  );
}
