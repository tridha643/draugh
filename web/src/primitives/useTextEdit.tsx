import { lazy, Suspense, useEffect, useState } from "react";
import type { PickedElement } from "../engine/bridge";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";
import { IconButton } from "./icons";

const TextEditor = lazy(() => import("./TextEditor"));

interface TextPick {
  readonly card: Card;
  readonly picked: PickedElement;
  readonly switching: boolean;
}

interface TextEditOptions {
  readonly client: DeskClient;
  readonly inspecting: boolean;
  readonly previewing: boolean;
  readonly onInspect: (id: string | null) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onMark: (id: string, picked: PickedElement) => void;
  readonly onApplied: () => void;
  readonly onNotify: (text: string) => void;
}

export function useTextEdit(card: Card, options: TextEditOptions) {
  const { client, inspecting, previewing, onInspect, onPicked, onMark, onApplied, onNotify } = options;
  const [armed, setArmed] = useState<Card | null>(null);
  const [target, setTarget] = useState<TextPick | null>(null);
  useEffect(() => {
    if (!inspecting) setArmed(null);
  }, [inspecting]);
  const available = card.kind === "html" && !card.component && !card.srcdoc && !previewing && client.online && !client.readonly;
  const start = () => {
    setArmed(armed ? null : card);
    onInspect(armed ? null : card.id);
    if (!armed) onNotify("Click the text you want to edit");
  };
  const close = () => setTarget(null);
  return {
    button: available && <IconButton icon="text" label={armed ? "Cancel text edit" : "Edit text"} active={!!armed} onClick={start} />,
    pick(picked: PickedElement, switching: boolean) {
      if (!inspecting || target) return;
      if (!armed) return onPicked(card.id, picked);
      onInspect(null);
      setTarget({ card: armed, picked, switching: switching || !available });
    },
    editor: target && (
      <Suspense fallback={null}>
        <TextEditor
          {...target}
          currentRev={previewing ? null : card.rev}
          client={client}
          onClose={close}
          onApplied={onApplied}
          onMark={() => {
            close();
            if (!client.readonly) onMark(card.id, target.picked);
          }}
        />
      </Suspense>
    ),
  };
}
