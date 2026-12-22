import {
  useCallback,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { NoteResizeEdge } from "../engine/notePlacement";
import type { RigHandle } from "../engine/rigHandles";
import type { SnapHit } from "../engine/snap";
import { isEditableTarget } from "./editableTarget";
import { commitTextDraft } from "./textDraftCommit";
import type { UseCanvasGesturesOptions } from "./canvasGestureOptions";
import { abortGesture, cancelPointer } from "./gestureAbort";
import { pressNoteHead, pressNoteResize, pressRigHandle } from "./gestureHandlePress";
import { pressCanvas } from "./gesturePress";
import { releasePointer } from "./gestureRelease";
import { gestureContext } from "./gestureRuntime";
import { flushGestureMove, trackPointer } from "./gestureTrack";
import { useGestureRuntime } from "./useGestureRuntime";

export interface CanvasGesturesController {
  readonly rigActive: RigHandle | null;
  readonly snapHits: readonly SnapHit[];
  readonly abortGestureRef: React.RefObject<() => boolean>;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly shortcutRef: React.RefObject<HTMLLabelElement | null>;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>, notify: (text: string) => void) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  readonly onRigHandle: (handle: RigHandle, event: ReactPointerEvent<SVGGElement>) => void;
  readonly onNoteHead: (id: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onNoteResize: (
    id: string,
    edge: NoteResizeEdge,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => void;
  readonly onTextDone: (raw: string | null) => void;
}

export function useCanvasGestures(options: UseCanvasGesturesOptions): CanvasGesturesController {
  const run = useGestureRuntime(options);
  const { rigActive, snapHits, shortcutRef, flushMoveRef } = run;

  const rigHandleDown = (handle: RigHandle, event: ReactPointerEvent<SVGGElement>): void =>
    pressRigHandle(run, handle, event);
  const rigHandleRef = useRef(rigHandleDown);
  rigHandleRef.current = rigHandleDown;
  const onRigHandle = useCallback(
    (handle: RigHandle, event: ReactPointerEvent<SVGGElement>) =>
      rigHandleRef.current(handle, event),
    [],
  );

  flushMoveRef.current = () => flushGestureMove(run);

  const abort = (): boolean => abortGesture(run);
  const abortGestureRef = useRef(abort);
  abortGestureRef.current = abort;

  const noteHeadDown = (id: string, event: ReactPointerEvent<HTMLDivElement>): void =>
    pressNoteHead(run, id, event);
  const noteHeadRef = useRef(noteHeadDown);
  noteHeadRef.current = noteHeadDown;
  const onNoteHead = useCallback(
    (id: string, event: ReactPointerEvent<HTMLDivElement>) => noteHeadRef.current(id, event),
    [],
  );

  const noteResizeDown = (
    id: string,
    edge: NoteResizeEdge,
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => pressNoteResize(run, id, edge, event);
  const noteResizeRef = useRef(noteResizeDown);
  noteResizeRef.current = noteResizeDown;
  const onNoteResize = useCallback(
    (id: string, edge: NoteResizeEdge, event: ReactPointerEvent<HTMLDivElement>) =>
      noteResizeRef.current(id, edge, event),
    [],
  );

  const onTextDone = (raw: string | null): void => {
    const draft = options.textDraft;
    options.setTextDraft(null);
    commitTextDraft(gestureContext(run), draft, raw);
  };

  const onContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!isEditableTarget(event.target)) event.preventDefault();
  }, []);

  return {
    rigActive,
    snapHits,
    abortGestureRef,
    onPointerDown: (event) => pressCanvas(run, event),
    onPointerMove: (event) => trackPointer(run, event),
    shortcutRef,
    onPointerUp: (event, notify) => releasePointer(run, event, notify),
    onPointerCancel: (event) => cancelPointer(run, event),
    onContextMenu,
    onRigHandle,
    onNoteHead,
    onNoteResize,
    onTextDone,
  };
}
