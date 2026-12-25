import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../host";
import type { PickedElement } from "../engine/bridge";
import type { CardTextChange } from "../engine/server-sync/cardText";
import type { DeskClient } from "../engine/server-sync/deskClient";
import { staticTextTarget } from "../engine/staticText";
import type { Card } from "../types";

interface EditorProps {
  readonly card: Card;
  readonly picked: PickedElement;
  readonly switching: boolean;
  readonly currentRev: number | null;
  readonly client: DeskClient;
  readonly onApplied: () => void;
  readonly onClose: () => void;
  readonly onMark: () => void;
}

const STALE = "The Card changed. Pick the text again or leave a Mark.";
const UNSUPPORTED = "Choose a single, unique text element on a static Card. Generated or nested text needs a Mark.";
const FAILED = "Couldn’t confirm the change. Check the latest revision and your connection.";

type Stage =
  | { step: "reading" | "saving" | "undoing" }
  | { step: "blocked"; reason: string }
  | { step: "editing"; version: Pick<CardTextChange, "id" | "rev" | "baseVersion">; target: NonNullable<ReturnType<typeof staticTextTarget>> }
  | { step: "preview"; change: CardTextChange; editing: Editing }
  | { step: "saved"; change: CardTextChange };

type Editing = Extract<Stage, { step: "editing" }>;

async function readTarget({ client, card, picked }: EditorProps): Promise<Stage> {
  const source = await client.readCardText(card);
  if (!source) return { step: "blocked", reason: "Couldn’t verify this revision. Refresh the Card or leave a Mark." };
  const target = staticTextTarget(source.content, picked.element);
  return target ? { step: "editing", version: source.version, target } : { step: "blocked", reason: UNSUPPORTED };
}

export default function TextEditor(props: EditorProps) {
  const { card, currentRev, switching, client, onClose, onApplied, onMark } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [stage, setStage] = useState<Stage>({ step: "reading" });
  const [draft, setDraft] = useState("");
  const busy = stage.step === "saving" || stage.step === "undoing";
  useEffect(() => {
    if (switching || card.rev !== currentRev) return;
    let active = true;
    void readTarget(props).then((next) => {
      if (!active) return;
      if (next.step === "editing") setDraft(next.target.text);
      setStage(next);
    }).catch(() => {
      if (active) setStage({ step: "blocked", reason: UNSUPPORTED });
    });
    return () => { active = false; };
  }, [card, client, switching]);

  const write = async () => {
    if (stage.step !== "preview" && stage.step !== "saved") return;
    const undo = stage.step === "saved";
    setStage({ step: undo ? "undoing" : "saving" });
    const change = await client.writeCardText(stage.change);
    onApplied();
    if (!change) setStage({ step: "blocked", reason: FAILED });
    else if (undo) onClose();
    else setStage({ step: "saved", change });
  };
  const rev = stage.step === "saved" ? stage.change.rev : card.rev;
  const stale = switching || (currentRev !== card.rev && currentRev !== rev);
  const shown: Stage = !busy && stale ? { step: "blocked", reason: STALE } : stage;
  useLayoutEffect(() => {
    const panel = dialog.current!;
    if (!panel.open) panel.showModal();
    panel.scrollTop = 0;
    panel.querySelector<HTMLElement>(shown.step === "editing" ? "textarea" : "header")?.focus();
  }, [shown.step]);
  return createPortal(
    <dialog
      ref={dialog}
      className="text-editor"
      aria-label="Edit text"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (busy && e.key === "Escape") e.preventDefault();
      }}
      onCopy={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onCancel={(e) => { if (busy) e.preventDefault(); }}
      onClose={(e) => {
        if (e.currentTarget.open) return;
        if (busy) e.currentTarget.showModal();
        else onClose();
      }}
    >
      <header tabIndex={-1} className="gen-dialog__head">
        <span>Edit text · {card.title} · v{rev}</span>
        <button className="gen-dialog__close" disabled={busy} onClick={onClose}>{stage.step === "saved" ? "Done" : "Cancel"}</button>
      </header>
      <EditorBody stage={shown} draft={draft} onDraft={setDraft} onStage={setStage} onWrite={write} onMark={client.readonly ? undefined : onMark} />
    </dialog>,
    portalTarget(),
  );
}

interface BodyProps {
  stage: Stage;
  draft: string;
  onDraft: (text: string) => void;
  onStage: (stage: Stage) => void;
  onWrite: () => void;
  onMark: (() => void) | undefined;
}

function EditorBody({ stage, draft, onDraft, onStage, onWrite, onMark }: BodyProps) {
  switch (stage.step) {
    case "reading":
      return <span role="status">Checking source…</span>;
    case "saving":
    case "undoing":
      return <span role="status">Saving…</span>;
    case "blocked":
      return <><span role="alert">{stage.reason}</span>{onMark && <button className="gen-btn" onClick={onMark}>Leave a Mark</button>}</>;
    case "editing":
      return <TextDraft stage={stage} draft={draft} onDraft={onDraft} onStage={onStage} />;
    case "preview":
      return <>
        <div><small>Original</small><p>{stage.editing.target.text}</p></div>
        <div><small>Replacement</small><p>{draft}</p></div>
        <footer className="gen-dialog__foot">
          <button className="gen-btn" onClick={() => onStage(stage.editing)}>Back</button>
          <button className="gen-btn gen-btn--primary" onClick={onWrite}>Save change</button>
        </footer>
      </>;
    case "saved":
      return <>
        <div role="status"><small>Saved</small><p>{draft}</p></div>
        <button className="gen-btn" onClick={onWrite}>Undo edit</button>
      </>;
  }
}

function TextDraft({ stage, draft, onDraft, onStage }: Pick<BodyProps, "draft" | "onDraft" | "onStage"> & { stage: Editing }) {
  const patch = stage.target.replace(draft);
  const preview = () => patch && onStage({
    step: "preview", change: { ...patch, ...stage.version }, editing: stage,
  });
  return <>
    <textarea className="gen-dialog__field" aria-label="Replacement text" rows={3} maxLength={1000}
      value={draft} onChange={(e) => onDraft(e.target.value)} />
    {!patch && draft !== stage.target.text && <span role="alert">Enter nonempty text that keeps this element unique for undo.</span>}
    <button className="gen-btn gen-btn--primary" disabled={!patch} onClick={preview}>Preview change</button>
  </>;
}
