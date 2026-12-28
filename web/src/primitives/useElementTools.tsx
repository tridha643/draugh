import { lazy, Suspense, useEffect, useState } from "react";
import { flushSync } from "react-dom";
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

const PICK_TOOLS = {
  text: { icon: "text", label: "Edit text", activeLabel: "Cancel text edit" },
  comment: { icon: "note", label: "Comment on an element", activeLabel: "Cancel comment" },
  inspect: { icon: "inspect", label: "Inspect element", activeLabel: "Stop inspecting" },
} as const;
type PickTool = keyof typeof PICK_TOOLS;

interface Armed {
  readonly tool: PickTool;
  readonly card: Card;
}

interface ElementToolOptions {
  readonly client: DeskClient;
  readonly inspecting: boolean;
  readonly previewing: boolean;
  readonly onInspect: (id: string | null, commenting?: boolean) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onMark: (id: string, picked: PickedElement) => void;
  readonly onApplied: () => void;
  readonly onNotify: (text: string) => void;
}

function toolsFor(card: Card, { client, previewing }: ElementToolOptions): readonly PickTool[] {
  if (card.kind !== "html") return [];
  if (previewing || client.readonly) return ["inspect"];
  return card.component || card.srcdoc || !client.online ? ["comment", "inspect"] : ["text", "comment", "inspect"];
}

export function useElementTools(card: Card, options: ElementToolOptions) {
  const { client, inspecting, previewing, onInspect, onPicked, onMark, onApplied, onNotify } = options;
  const [armed, setArmed] = useState<Armed | null>(null);
  const [target, setTarget] = useState<TextPick | null>(null);
  useEffect(() => {
    if (!inspecting) setArmed(null);
  }, [inspecting]);
  const tools = toolsFor(card, options);
  const active = inspecting ? (armed?.tool ?? "inspect") : null;
  const toggle = (tool: PickTool) => {
    const starts = active !== tool;
    setArmed(starts ? { tool, card } : null);
    onInspect(starts ? card.id : null, tool === "comment");
    if (starts && tool === "text") onNotify("Click the text you want to edit");
  };
  const comment = (picked: PickedElement, stale: boolean) => {
    if (stale) {
      onInspect(null);
      return onNotify("The Card changed. Choose Comment again.");
    }
    // why: the page can post a second pick before the next render, and each one would save a note.
    flushSync(() => onMark(card.id, picked));
  };
  const close = () => setTarget(null);
  return {
    buttons: tools.map((tool) => {
      const { icon, label, activeLabel } = PICK_TOOLS[tool];
      return <IconButton key={tool} icon={icon} label={active === tool ? activeLabel : label} active={active === tool} onClick={() => toggle(tool)} />;
    }),
    pick(picked: PickedElement, switching: boolean) {
      if (!inspecting || target) return;
      if (!armed || armed.tool === "inspect") return onPicked(card.id, picked);
      const stale = switching || !tools.includes(armed.tool);
      if (armed.tool === "comment") return comment(picked, stale);
      onInspect(null);
      setTarget({ card: armed.card, picked, switching: stale });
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
