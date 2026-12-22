import { useEffect } from "react";
import { pastedDocKind, pastedMermaid } from "../engine/docCards";
import { looksLikeHtmlSnippet, snippetId, snippetTitle } from "../engine/snippet";
import { isTldrCopy } from "../engine/tldrCopyCheck";
import { parseXUrl } from "../engine/xUrl";
import type { Board } from "../types";
import { isEditableTarget } from "./editableTarget";
import { imageFiles, videoFiles } from "./mediaFiles";
import { newId } from "./newIds";
import { findSelection } from "./selectionClipboard";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import type { DiagramCards } from "./useDiagramCards";
import type { MediaCards } from "./useMediaCards";
import type { useSelectionClipboard } from "./useSelectionClipboard";
import type { TextCards } from "./useTextCards";

const tldrCopy = (html: string, text: string): string | null =>
  isTldrCopy(html) ? html : isTldrCopy(text) ? text : null;

const tldrPasteError = (error: unknown): string =>
  error instanceof Error && !(error instanceof SyntaxError) ? error.message : "Invalid tldraw selection";

function soleFrame(frames: Board["frames"], ink: Board["ink"]): string | null {
  const [frame] = frames;
  if (!frame || frames.length !== 1) return null;
  return ink.every((shape) => shape.parentId === frame.id) ? frame.id : null;
}

interface ClipboardPastes extends MediaCards, TextCards, DiagramCards {
  readonly ingestXUrl: (url: string) => void;
  readonly pasteSelection: ReturnType<typeof useSelectionClipboard>;
}

export function useClipboardPaste(options: CardInsertionOptions, pastes: ClipboardPastes): void {
  const { stateRef, readonlyRef, cameraController, selectionState, showToast } = options;
  const { viewCenter } = cameraController;
  const { restoreSelectionSnapshot, setEngaged } = selectionState;
  const {
    ingestXUrl,
    insertImage,
    insertVideo,
    pasteSelection,
    placeDiagram,
    placeDocCard,
    placeMermaidCard,
    placeTextCard,
  } = pastes;

  useEffect(() => {
    let active = true;
    async function pasteTldr(copy: string) {
      try {
        const [{ importRecords }, { clipboardRecords }] = await Promise.all([
          import("../engine/tldrImport"),
          import("../engine/tldrClipboard"),
        ]);
        const state = stateRef.current;
        if (!active || readonlyRef.current || !state.loaded) return;
        const board = state.present();
        const { next, warnings } = importRecords(board, clipboardRecords(copy), newId("tldr"), viewCenter());
        const ink = next.ink.slice(board.ink.length);
        const frames = next.frames.slice(board.frames.length);
        const frame = soleFrame(frames, ink);
        state.commitBoard(next);
        setEngaged(null);
        restoreSelectionSnapshot({
          ink: new Set(frame ? [] : ink.map((s) => s.id)), frame, cards: new Set(), notes: new Set(), edge: null,
        });
        if (warnings.length) showToast(warnings.join(". "));
      } catch (error) {
        showToast(tldrPasteError(error));
      }
    }
    const textPaste = (text: string): (() => void) | null => {
      const source = pastedMermaid(text);
      if (source) {
        return () => void import("../engine/mermaid").then(({ parseMermaid }) => {
          const graph = parseMermaid(source, true);
          return graph ? placeDiagram(graph) : placeMermaidCard(source);
        }).catch(() => showToast("Couldn’t paste the diagram"));
      }
      const xUrl = parseXUrl(text);
      if (xUrl) return () => ingestXUrl(xUrl);
      if (looksLikeHtmlSnippet(text)) {
        const html = text.trim();
        return () => void placeTextCard({ id: snippetId(), kind: "html", title: snippetTitle(html), content: html });
      }
      const docKind = pastedDocKind(text);
      if (!docKind) return null;
      return () => void placeDocCard(docKind, text.trim(), docKind === "md" ? "Notes" : "Diff");
    };
    const mediaPaste = (files: FileList | undefined): (() => void) | null => {
      const images = imageFiles(files);
      const videos = videoFiles(files);
      if (images.length === 0 && videos.length === 0) return null;
      return () => {
        for (const file of images) void insertImage(file);
        for (const video of videos) void insertVideo(video.file, video.mimeType);
      };
    };
    const clipboardPaste = (data: DataTransfer | null): (() => void) | null => {
      const token = data?.getData("application/x-draugh");
      const selection = token && findSelection(token);
      if (selection) return () => void selection.then(pasteSelection);
      const html = data?.getData("text/html") ?? "";
      const text = data?.getData("text/plain") ?? "";
      const copy = tldrCopy(html, text);
      if (copy) return () => void pasteTldr(copy);
      return mediaPaste(data?.files) ?? textPaste(text);
    };
    const onPaste = (event: ClipboardEvent): void => {
      if (event.defaultPrevented || isEditableTarget(event.composedPath()[0] ?? event.target) || readonlyRef.current) return;
      const paste = clipboardPaste(event.clipboardData);
      if (!paste) return;
      event.preventDefault();
      paste();
    };
    window.addEventListener("paste", onPaste);
    return () => {
      active = false;
      window.removeEventListener("paste", onPaste);
    };
  }, [ingestXUrl, insertImage, insertVideo, pasteSelection, placeDiagram, placeDocCard, placeMermaidCard, placeTextCard, readonlyRef, restoreSelectionSnapshot, setEngaged, showToast, stateRef, viewCenter]);
}
