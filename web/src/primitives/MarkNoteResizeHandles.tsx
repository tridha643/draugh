import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import type { NoteResizeEdge } from "../engine/notePlacement";

const RESIZE_EDGES: readonly NoteResizeEdge[] = ["e", "s", "se"];
const WIDTH_EDGES: readonly NoteResizeEdge[] = ["e", "se"];
const RESIZE_LABEL: Record<NoteResizeEdge, string> = { e: "Resize width", s: "Resize height", se: "Resize note" };

export function MarkNoteResizeHandles({
  id,
  isWidthOnly,
  onPointerDown,
}: {
  readonly id: string;
  readonly isWidthOnly: boolean;
  readonly onPointerDown: (id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => void;
}): ReactElement {
  return (
    <>
      {(isWidthOnly ? WIDTH_EDGES : RESIZE_EDGES).map((edge) => (
        <div
          key={edge}
          className="mark-note__resize"
          data-note-resize={edge}
          role="separator"
          aria-label={RESIZE_LABEL[edge]}
          onPointerDown={(e) => onPointerDown(id, isWidthOnly ? "e" : edge, e)}
        />
      ))}
    </>
  );
}
