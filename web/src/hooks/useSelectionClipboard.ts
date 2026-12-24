import { useCallback, useEffect, useRef } from "react";
import { playCopySweep } from "../engine/copySweep";
import type { Card } from "../types";
import { inkElementsOf, queryCardEl, queryFrameEl } from "./canvasElements";
import { isEditableTarget } from "./editableTarget";
import { captureSelection, findSelection, makeCopies, rememberSelection } from "./selectionClipboard";
import type { BoardStateHandle } from "./boardStateHandle";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import type { SelectionSnapshot } from "./selectionSnapshot";

type PastedSelection = NonNullable<Awaited<ReturnType<typeof findSelection>>>;
type SelectionCopies = ReturnType<typeof makeCopies>;

async function createPastedCards(
  { stateRef, readonlyRef, client, showToast }: CardInsertionOptions,
  source: PastedSelection,
  cards: readonly Card[],
): Promise<boolean> {
  const contents = await source.contents;
  if (!contents || contents.includes(null)) {
    showToast("Couldn’t read the copied cards");
    return false;
  }
  const order = stateRef.current.present().cards.length;
  for (const [i, card] of cards.entries()) {
    if (readonlyRef.current) return false;
    const { kind, title, frame } = card;
    const created = await client.createCard(card.id, { kind, title, frame, ...contents[i]! }, order + i);
    if (!created) {
      await stateRef.current.refresh();
      showToast(`Pasted ${i} of ${cards.length} cards. Couldn’t finish pasting.`);
      return false;
    }
  }
  await stateRef.current.refresh();
  return true;
}

function commitPastedCopies(
  state: BoardStateHandle,
  { cards, ink, frames }: SelectionCopies,
  online: boolean,
): void {
  if (!ink.length && !frames.length && online) return;
  const board = state.present();
  state.commitBoard({
    ...board,
    cards: online ? board.cards : [...board.cards, ...cards.map((c, i) => ({ ...c, order: board.cards.length + i }))],
    ink: [...board.ink, ...ink],
    frames: [...board.frames, ...frames],
  });
}

function pastedSnapshot({ cards, ink, selectedFrame }: SelectionCopies): SelectionSnapshot {
  return {
    cards: new Set(selectedFrame ? [] : cards.map((c) => c.id)),
    ink: new Set(selectedFrame ? [] : ink.map((s) => s.id)),
    frame: selectedFrame,
    edge: null,
    notes: new Set(),
  };
}

export function useSelectionClipboard(
  options: CardInsertionOptions,
): (source: PastedSelection | null) => Promise<void> {
  const { stateRef, worldRef, readonlyRef, client, cameraController, selectionState, showToast } = options;
  const { viewportWorld, revealFrame } = cameraController;
  const { selectionRef, restoreSelectionSnapshot, setEngaged } = selectionState;

  const lastPaste = useRef({ token: "", count: 0 });
  const pasteSelection = useCallback(async (source: PastedSelection | null) => {
    if (!source) {
      showToast("Copy the selection again with the original tab open");
      return;
    }
    if (readonlyRef.current) return;
    const count = lastPaste.current.token === source.token ? lastPaste.current.count + 1 : 1;
    lastPaste.current = { token: source.token, count };
    const copies = makeCopies(source, viewportWorld(), count, client.board);
    if (copies.cards.length && client.online) {
      const created = await createPastedCards(options, source, copies.cards);
      if (!created) return;
    }
    if (readonlyRef.current) return;
    commitPastedCopies(stateRef.current, copies, client.online);
    const { frames, selectedFrame } = copies;
    if (selectedFrame) revealFrame(frames.find((f) => f.id === selectedFrame)!);
    setEngaged(null);
    restoreSelectionSnapshot(pastedSnapshot(copies));
  }, [client, readonlyRef, restoreSelectionSnapshot, revealFrame, setEngaged, showToast, stateRef, viewportWorld]);

  useEffect(() => {
    const onCopy = (event: ClipboardEvent): void => {
      if (event.defaultPrevented || !event.clipboardData || isEditableTarget(event.composedPath()[0] ?? event.target) || window.getSelection()?.toString()) return;
      const source = captureSelection(stateRef.current.present(), selectionRef.current, client.online, client.board);
      if (!source) return;
      rememberSelection(source);
      event.clipboardData.setData("application/x-draugh", source.token);
      event.clipboardData.setData("text/plain", [
        ...source.cards.map((c) => c.title),
        ...source.frames.map((f) => f.name),
        ...source.ink.map((s) => s.kind === "text" ? s.text : "label" in s ? s.label : ""),
      ].filter(Boolean).join("\n") || "Draugh selection");
      event.preventDefault();
      const world = worldRef.current;
      playCopySweep(
        ...source.cards.map((c) => queryCardEl(world, c.id)),
        ...source.frames.map((f) => queryFrameEl(world, f.id)),
        ...inkElementsOf(world, source.ink.map((s) => s.id)),
      );
    };
    window.addEventListener("copy", onCopy);
    return () => window.removeEventListener("copy", onCopy);
  }, [client, selectionRef, stateRef, worldRef]);

  return pasteSelection;
}
