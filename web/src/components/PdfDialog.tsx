import { useLayoutEffect, useRef, useState } from "react";
import type { Palette } from "../../../src/domain/board-values";
import { MAX_PDF_CARDS, pdfCardIssue } from "../../../src/domain/card-pdf";
import { fetchCardPdf } from "../engine/server-sync/cardPdf";
import type { Card } from "../types";
import { ToolbarGlyph } from "./ToolbarButton";
import "./pdfDialog.css";

export interface PdfSelection {
  readonly boardId: string;
  readonly palette: Palette;
  readonly cards: readonly Card[];
}

function selectionIssue(cards: readonly Card[]) {
  if (cards.length > MAX_PDF_CARDS) return `Select up to ${MAX_PDF_CARDS} Cards at a time.`;
  if (!cards.length || cards.some((card) => !card.baseVersion)) return "Refresh the Board to load saved revisions before exporting.";
  return cards.map(pdfCardIssue).find(Boolean);
}

export function PdfDialog({ selection, onClose }: { selection: PdfSelection; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cards, setCards] = useState(selection.cards);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const issue = selectionIssue(cards);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    return () => request.current?.abort();
  }, []);

  function move(from: number, to: number) {
    const next = [...cards];
    next.splice(to, 0, ...next.splice(from, 1));
    setCards(next);
  }

  async function download() {
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setBusy(true);
    try {
      const blob = await fetchCardPdf(selection.boardId, selection.palette, cards, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = selection.boardId + ".pdf";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "PDF export failed. Try again.");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-label="Export Cards as PDF" className="account-dialog" onClose={onClose}
      onKeyDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <section className="account-panel">
        <header>
          <h1>Export as PDF</h1>
          <button onClick={onClose}>Cancel</button>
        </header>
        <p>Each page shows one saved Card from the top of its frame. Board annotations, marks and notes are excluded. Remote resources won’t load.</p>
        {cards.length <= MAX_PDF_CARDS && (
          <ol className="pdf-pages" aria-label="Page order">
            {cards.map(({ id, title, rev }, index) => (
              <li key={id}>
                <div>
                  <span title={id}>{title || id}</span>
                  <small>v{rev}</small>
                  <button aria-label={`Move ${title || id} up`} disabled={busy || index === 0} onClick={() => move(index, index - 1)}>
                    <ToolbarGlyph d="m5 12 5-5 5 5" />
                  </button>
                  <button aria-label={`Move ${title || id} down`} disabled={busy || index === cards.length - 1} onClick={() => move(index, index + 1)}>
                    <ToolbarGlyph d="m5 8 5 5 5-5" />
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
        {(issue || error) && <p role="alert" className="account-warning">{issue || error}</p>}
        <button className="account-primary" disabled={busy || !!issue} onClick={download}>
          {busy ? "Preparing PDF…" : "Download PDF"}
        </button>
      </section>
    </dialog>
  );
}
