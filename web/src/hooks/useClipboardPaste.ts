import { useEffect } from "react";
import { pastedDocKind, pastedMermaid } from "../engine/docCards";
import { looksLikeHtmlSnippet, snippetId, snippetTitle } from "../engine/snippet";
import { isTldrCopy } from "../engine/tldrCopyCheck";
import { parseXUrl } from "../engine/xUrl";
import { isEditableTarget } from "./editableTarget";
import { imageFiles, videoFiles } from "./mediaFiles";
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
        const { pasteTldrCopy } = await import("./tldrPaste");
        const state = stateRef.current;
        if (!active || readonlyRef.current || !state.loaded) return;
        pasteTldrCopy(options, copy);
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
