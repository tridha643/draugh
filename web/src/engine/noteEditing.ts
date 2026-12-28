export type NoteCommitVia = "blur" | "tab" | "save" | "send" | "cancel";

interface NoteKey {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
  readonly typed?: boolean;
}

export function noteKeyAction(e: NoteKey): Exclude<NoteCommitVia, "blur"> | null {
  if (e.isComposing) return null;
  if (e.key === "Escape") return "cancel";
  if (e.key === "Tab" && !e.shiftKey) return e.typed ? "tab" : null;
  if (e.key !== "Enter") return null;
  if (e.metaKey || e.ctrlKey) return "send";
  return e.shiftKey ? null : "save";
}

export type NoteEditOutcome = { readonly kind: "keep"; readonly text: string } | { readonly kind: "discard" };

export function noteEditOutcome(e: {
  readonly via: NoteCommitVia;
  readonly text: string;
  readonly committed: string;
  readonly saved: boolean;
  readonly fresh: boolean;
  readonly touched: boolean;
}): NoteEditOutcome {
  if (e.via === "cancel") return e.committed || !e.fresh ? { kind: "keep", text: e.committed } : { kind: "discard" };
  if (!e.text && e.fresh) return { kind: "discard" };
  if (e.text || e.saved) return { kind: "keep", text: e.text };
  return e.via === "blur" && e.touched ? { kind: "keep", text: "" } : { kind: "discard" };
}
