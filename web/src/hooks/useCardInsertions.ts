import { useCallback, useEffect, useRef, type ChangeEvent, type DragEvent as ReactDragEvent } from "react";
import { edgeLookFromPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import { type DeskClient } from "../engine/server-sync/deskClient";
import { edgeId } from "../engine/bindings";
import { screenToWorld, unionBoundsOrNull } from "../engine/camera";
import { docCardId, docFileKind, docTitle, pastedDocKind, pastedMermaid, type DocKind } from "../engine/docCards";
import { looksLikeHtmlSnippet, snippetId, snippetTitle } from "../engine/snippet";
import { droppedImageUrl } from "../engine/floatingCanvas";
import { bringToFront } from "../engine/interaction";
import type { RegionMark } from "../engine/generate";
import type { DiagramGraph } from "../engine/mermaid";
import { inkShapeBounds } from "../engine/riggingGeometry";
import { CARD_SIZE_POLICY } from "../../../src/domain/card-sizing";
import { clipboardRecords, isTldrCopy } from "../engine/tldrClipboard";
import { parseXUrl, xUrlParts } from "../engine/xUrl";
import type { Card, Frame, ImageContent } from "../types";
import type { CardKind } from "../../../src/domain/board-values";
import type { Point } from "../../../src/domain/geo";
import type { useBoardState } from "../useBoardState";
import {
  EMBED_PX,
  findFreeCardFrame,
  IMAGE_MAX_PX,
  imageFiles,
  imageSize,
  isEditableTarget,
  newId,
  newSeed,
  readDataUrl,
  SNIPPET_GAP_PX,
  SNIPPET_H_PX,
  SNIPPET_W_PX,
  videoFiles,
  X_SLOT,
} from "./canvasHelpers";
import type { CameraController } from "./useCameraController";
import { captureSelection, findSelection, makeCopies, rememberSelection } from "./selectionClipboard";
import type { SelectionController } from "./useSelectionState";

type BoardStateHandle = ReturnType<typeof useBoardState>;

/** A tldraw copy, from the clipboard's HTML first, then its plain text. */
const tldrCopy = (html: string, text: string): string | null =>
  isTldrCopy(html) ? html : isTldrCopy(text) ? text : null;

export interface UseCardInsertionsOptions {
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly readonlyRef: React.RefObject<boolean>;
  readonly client: DeskClient;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly arrowPrefsRef: React.RefObject<ArrowPrefs>;
  readonly showToast: (text: string) => void;
}

export interface CardInsertionsController {
  readonly connectCards: (from: string, to: string) => void;
  readonly onDialogEmbed: (raw: string) => void;
  readonly placeDiagram: (graph: DiagramGraph) => void;
  readonly placeMermaidCard: (source: string) => void;
  readonly onDialogSend: (prompt: string) => void;
  readonly sendSelectionRequest: (request: RegionMark) => Promise<boolean>;
  readonly sendWireframe: () => Promise<void>;
  readonly onFork: (cardId: string) => void;
  readonly onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onImageInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function useCardInsertions(options: UseCardInsertionsOptions): CardInsertionsController {
  const {
    stateRef,
    readonlyRef,
    client,
    cameraController,
    selectionState,
    arrowPrefsRef,
    showToast,
  } = options;
  const { cameraRef, rootRectRef, viewCenter, viewportWorld, revealFrame, localPoint } =
    cameraController;
  const { setSelection, selectionRef } = selectionState;

  const addLocalCard = useCallback(
    (card: Card) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      boardState.commitBoard(
        bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])),
      );
    },
    [stateRef],
  );

  /**
   * ⌘V / Embed of an x.com link: an optimistic "Fetching…" card appears at once in the slot the server will
   * use (right of the rightmost card), centered in view, then the hydrated card with its 2× X shot replaces it.
   */
  const ingestXUrl = useCallback(
    (url: string) => {
      const boardState = stateRef.current;
      const parts = xUrlParts(url);
      const existingCards = boardState
        .present()
        .cards.filter((card) => !card.id.startsWith("x-pending-"));
      const rightmostX =
        existingCards.length === 0
          ? null
          : Math.max(...existingCards.map((card) => card.frame.x + card.frame.w));
      const frame =
        rightmostX === null
          ? { x: 60, y: 60, w: X_SLOT.w, h: X_SLOT.h }
          : { x: rightmostX + X_SLOT.gap, y: 40, w: X_SLOT.w, h: X_SLOT.h };
      const pendingId = newId("x-pending");
      const handle = parts?.handle ?? "x";
      const placeholder: Card = {
        id: pendingId,
        kind: "x-post",
        title: `x.com/${handle}`,
        rev: 0,
        order: 0,
        frame,
        x: { url, author: { name: handle, handle }, text: "", mediaUrls: [], pending: true },
      };
      revealFrame(frame);
      if (!client.online) {
        addLocalCard({ ...placeholder, x: { ...placeholder.x!, pending: false } });
        return;
      }
      boardState.addTransientCard(placeholder);
      // SSE never echoes this browser's own writes, so merge the hydrated card in directly.
      void client.ingestX(url).then(async (ids) => {
        if (ids) await boardState.refresh();
        boardState.deleteCards(new Set([pendingId]));
        if (!ids) showToast("Couldn't fetch that x.com post");
        else if (ids[0]) setSelection(new Set([ids[0]]));
      });
    },
    [addLocalCard, client, revealFrame, setSelection, showToast, stateRef],
  );

  const insertImage = useCallback(
    async (file: File, at?: Point) => {
      const [uploaded, size] = await Promise.all([client.uploadAsset(file), imageSize(file)]);
      const url = uploaded ?? (await readDataUrl(file));
      const zoom = cameraRef.current.z;
      const scale = Math.min(1, IMAGE_MAX_PX / size.w, IMAGE_MAX_PX / size.h) / zoom;
      const width = size.w * scale;
      const height = size.h * scale;
      const center = at ?? viewCenter();
      const frame: Frame = { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height };
      const image: ImageContent = {
        url,
        alt: file.name || "image",
        naturalWidth: size.w,
        naturalHeight: size.h,
      };
      const id = newId("img");
      const title = file.name || "image";
      addLocalCard({ id, kind: "image", title, rev: 1, order: 0, frame, image });
      const zIndex = stateRef.current.present().cards.filter((card) => card.id !== id).length;
      if (
        uploaded &&
        (await client.createCard(id, { kind: "image", title, content: JSON.stringify(image), frame }, zIndex))
      ) {
        await stateRef.current.refresh();
      }
    },
    [addLocalCard, cameraRef, client, stateRef, viewCenter],
  );

  const insertVideo = useCallback(
    async (file: File, mimeType: string, at?: Point) => {
      if (!client.online) {
        showToast("Offline — video not uploaded");
        return;
      }
      const uploaded = await client.uploadAsset(file, mimeType);
      if (!uploaded) {
        showToast("Couldn't upload video (MP4/WebM/MOV up to 64 MiB)");
        return;
      }
      const title = (file.name.replace(/\.[^.]+$/, "") || "Video").slice(0, 80);
      const id = newId("vid");
      const { videoCardHtml } = await import("../engine/generate");
      const content = videoCardHtml(uploaded, title);
      const zoom = cameraRef.current.z;
      const cards = stateRef.current.present().cards;
      const frame = findFreeCardFrame(
        cards,
        at ?? viewCenter(),
        CARD_SIZE_POLICY.html.w / zoom,
        380 / zoom,
        SNIPPET_GAP_PX / zoom,
      );
      revealFrame(frame);
      const created = await client.createCard(
        id,
        { kind: "html", title, content, frame },
        cards.length,
      );
      showToast(created ? `Added ${title}` : "Video card was rejected");
      if (created) {
        await stateRef.current.refresh();
        setSelection(new Set([id]));
      }
    },
    [cameraRef, client, revealFrame, setSelection, showToast, stateRef, viewCenter],
  );

  /**
   * A pasted or dropped text card (HTML / SVG snippet, Markdown, diff) lands in the first free slot right of
   * `at` (view center by default). Offline, only HTML renders locally; Markdown and diffs need the server.
   */
  const placeTextCard = useCallback(
    async (
      card: {
        readonly id: string;
        readonly kind: CardKind;
        readonly title: string;
        readonly content: string;
      },
      at?: Point,
    ) => {
      const zoom = cameraRef.current.z;
      // Markdown and diffs take their kind width; pasted HTML keeps the snippet width. All three auto-fit height.
      const width = (card.kind === "html" ? SNIPPET_W_PX : CARD_SIZE_POLICY[card.kind].w) / zoom;
      const height = SNIPPET_H_PX / zoom;
      const cards = stateRef.current.present().cards;
      const frame = findFreeCardFrame(cards, at ?? viewCenter(), width, height, SNIPPET_GAP_PX / zoom);
      revealFrame(frame);

      if (!client.online) {
        if (card.kind === "html") {
          addLocalCard({
            id: card.id,
            kind: "html",
            title: card.title,
            rev: 1,
            order: 0,
            frame,
            srcdoc: card.content,
          });
        } else {
          showToast("Offline — card not created");
        }
        return;
      }

      const created = await client.createCard(
        card.id,
        { kind: card.kind, title: card.title, content: card.content, frame },
        cards.length,
      );
      showToast(created ? `Pasted ${card.title}` : "Card was rejected");
      if (created) {
        await stateRef.current.refresh();
        setSelection(new Set([card.id]));
      }
    },
    [addLocalCard, cameraRef, client, revealFrame, setSelection, showToast, stateRef, viewCenter],
  );

  const placeDocCard = useCallback(
    (kind: DocKind, content: string, fallbackTitle: string, at?: Point) =>
      placeTextCard(
        { id: docCardId(kind), kind, title: docTitle(kind, content, fallbackTitle), content },
        at,
      ),
    [placeTextCard],
  );

  const lastPaste = useRef({ token: "", count: 0 });
  const { restoreSelectionSnapshot, setEngaged } = selectionState;
  const pasteSelection = useCallback(async (source: Awaited<ReturnType<typeof findSelection>>) => {
    if (!source) {
      showToast("Copy the selection again with the original tab open");
      return;
    }
    if (readonlyRef.current) return;
    const count = lastPaste.current.token === source.token ? lastPaste.current.count + 1 : 1;
    lastPaste.current = { token: source.token, count };
    const copies = makeCopies(source, viewportWorld(), count, client.board);
    const { cards, ink, frames, selectedFrame } = copies;
    if (cards.length && client.online) {
      const contents = await source.contents;
      if (!contents || contents.includes(null)) {
        showToast("Couldn’t read the copied cards");
        return;
      }
      const order = stateRef.current.present().cards.length;
      for (const [i, card] of cards.entries()) {
        if (readonlyRef.current) return;
        const { kind, title, frame } = card;
        const created = await client.createCard(card.id, { kind, title, frame, ...contents[i]! }, order + i);
        if (!created) {
          await stateRef.current.refresh();
          showToast(`Pasted ${i} of ${cards.length} cards. Couldn’t finish pasting.`);
          return;
        }
      }
      await stateRef.current.refresh();
    }
    if (readonlyRef.current) return;
    const state = stateRef.current;
    const board = state.present();
    const cardIds = new Set(selectedFrame ? [] : cards.map((c) => c.id));
    if (ink.length || frames.length || !client.online) {
      state.commitBoard({
        ...board,
        cards: client.online ? board.cards : [...board.cards, ...cards.map((c, i) => ({ ...c, order: board.cards.length + i }))],
        ink: [...board.ink, ...ink],
        frames: [...board.frames, ...frames],
      });
    }
    if (selectedFrame) revealFrame(frames.find((f) => f.id === selectedFrame)!);
    setEngaged(null);
    restoreSelectionSnapshot({
      cards: cardIds, ink: new Set(selectedFrame ? [] : ink.map((s) => s.id)),
      frame: selectedFrame, edge: null, notes: new Set(),
    });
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
    };
    window.addEventListener("copy", onCopy);
    return () => window.removeEventListener("copy", onCopy);
  }, [client, selectionRef, stateRef]);

  const placeDiagram = useCallback(
    async (graph: DiagramGraph) => {
      const { diagramToInk } = await import("../engine/mermaid");
      const boardState = stateRef.current;
      const present = boardState.present();
      const ink = diagramToInk(
        graph,
        viewCenter(),
        { id: () => newId("ink"), seed: newSeed },
        1 / cameraRef.current.z,
      );
      if (readonlyRef.current) return;
      boardState.commitBoard({ ...present, ink: [...present.ink, ...ink] });
      setEngaged(null);
      restoreSelectionSnapshot({ cards: new Set(), ink: new Set(ink.map((s) => s.id)), notes: new Set(), edge: null, frame: null });
      showToast(`Placed ${graph.nodes.length} nodes · ${graph.edges.length} edges`);
    },
    [cameraRef, readonlyRef, restoreSelectionSnapshot, setEngaged, showToast, stateRef, viewCenter],
  );

  const placeMermaidCard = useCallback(
    async (source: string) => {
      const { mermaidCardMarkdown } = await import("../engine/mermaid");
      if (readonlyRef.current) return;
      await placeTextCard({
        id: docCardId("md"),
        kind: "md",
        title: "Mermaid diagram",
        content: mermaidCardMarkdown(source),
      });
    },
    [placeTextCard, readonlyRef],
  );

  // Global paste: selection, media, Mermaid, X post, HTML/SVG snippet, diff, Markdown.
  useEffect(() => {
    let active = true;
    async function pasteTldr(copy: string) {
      try {
        const { importRecords } = await import("../engine/tldrImport");
        const state = stateRef.current;
        if (!active || readonlyRef.current || !state.loaded) return;
        const board = state.present();
        const { next, warnings } = importRecords(board, clipboardRecords(copy), newId("tldr"), viewCenter());
        const ink = next.ink.slice(board.ink.length);
        const frames = next.frames.slice(board.frames.length);
        const frame = frames.length === 1 && ink.every((s) => s.parentId === frames[0]!.id) ? frames[0]!.id : null;
        state.commitBoard(next);
        setEngaged(null);
        restoreSelectionSnapshot({
          ink: new Set(frame ? [] : ink.map((s) => s.id)), frame, cards: new Set(), notes: new Set(), edge: null,
        });
        if (warnings.length) showToast(warnings.join(". "));
      } catch (error) {
        showToast(error instanceof Error && !(error instanceof SyntaxError) ? error.message : "Invalid tldraw selection");
      }
    }
    /** Pasted text in priority order: Mermaid, X post, HTML/SVG snippet, diff or Markdown. */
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
    /** Pasted images and videos, each inserted as its own card. */
    const mediaPaste = (files: FileList | undefined): (() => void) | null => {
      const images = imageFiles(files);
      const videos = videoFiles(files);
      if (images.length === 0 && videos.length === 0) return null;
      return () => {
        for (const file of images) void insertImage(file);
        for (const video of videos) void insertVideo(video.file, video.mimeType);
      };
    };
    /** What a paste inserts, or null to leave it to the browser: a Draugh selection, a tldraw copy, media, then text. */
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

  /** Persists a card → card lineage edge; the server keys edges by their target card. */
  const connectCards = useCallback(
    (from: string, to: string) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      if (present.edges.some((edge) => edge.from === from && edge.to === to)) {
        showToast("Already connected");
        return;
      }
      const next = {
        ...present,
        edges: [
          ...present.edges,
          { id: edgeId(from, to), from, to, ...edgeLookFromPrefs(arrowPrefsRef.current) },
        ],
      };
      boardState.commitBoard(next);
      void boardState.client.patchIncomingEdges(to, next.edges);
    },
    [arrowPrefsRef, showToast, stateRef],
  );

  const embedUrl = useCallback(
    async (raw: string) => {
      const xUrl = parseXUrl(raw);
      if (xUrl) {
        ingestXUrl(xUrl);
        return;
      }
      const { embedCardHtml, normalizeEmbedUrl } = await import("../engine/generate");
      const url = normalizeEmbedUrl(raw);
      if (!url) return;
      const zoom = cameraRef.current.z;
      const rect = rootRectRef.current;
      const width = Math.min(EMBED_PX.w, rect.width * 0.8) / zoom;
      const height = Math.min(EMBED_PX.h, rect.height * 0.7) / zoom;
      const center = viewCenter();
      // A web embed is a fixed viewport onto another page; its height never follows content.
      const frame: Frame = {
        x: center.x - width / 2,
        y: center.y - height / 2,
        w: width,
        h: height,
        heightMode: "fixed",
      };
      revealFrame(frame);
      const title = new URL(url).hostname;
      const html = embedCardHtml(url);
      const id = newId("embed");
      if (!client.online) {
        addLocalCard({ id, kind: "html", title, rev: 1, order: 0, frame, srcdoc: html });
        return;
      }
      const created = await client.createCard(
        id,
        { kind: "html", title, content: html, frame },
        stateRef.current.present().cards.length,
      );
      showToast(created ? `Embedded ${title} · double-click to interact` : "Embed was rejected");
      if (created) {
        await stateRef.current.refresh();
        setSelection(new Set([id]));
      }
    },
    [
      addLocalCard,
      cameraRef,
      client,
      ingestXUrl,
      revealFrame,
      rootRectRef,
      setSelection,
      showToast,
      stateRef,
      viewCenter,
    ],
  );

  const onDialogEmbed = useCallback((raw: string) => void embedUrl(raw), [embedUrl]);

  const onDialogSend = useCallback(
    (prompt: string) => {
      void import("../engine/generate").then(({ regionMark, textToDiagramPrompt }) =>
        client
          .postRegionMark(regionMark(textToDiagramPrompt(prompt), viewportWorld(), null, []))
          .then((id) => {
            showToast(id ? `Sent diagram request to agent (#${id})` : "Offline — diagram request not sent");
          }),
      );
    },
    [client, showToast, viewportWorld],
  );

  const sendSelectionRequest = useCallback(async (request: RegionMark) => {
    if (readonlyRef.current) return false;
    const id = await client.postRegionMark(request);
    if (!id) {
      showToast("Couldn’t save the request. Try again.");
      return false;
    }
    const sent = await client.submitFeedback({ markIds: [id] });
    await stateRef.current.refresh();
    showToast(sent?.markIds.includes(id) ? `Submitted request (#${id})` : `Saved #${id}. Use its Send button to retry.`);
    return true;
  }, [client, readonlyRef, showToast, stateRef]);

  const sendWireframe = useCallback(async () => {
    const { selection: cardIds, inkSelection: inkIds, selectedFrame: frameId } = selectionRef.current;
    const present = stateRef.current.present();
    const frame = present.frames.find((candidate) => candidate.id === frameId);
    const pickedBounds = [
      ...present.cards.filter((card) => cardIds.has(card.id)).map((card) => card.frame),
      ...present.ink.filter((shape) => inkIds.has(shape.id)).map(inkShapeBounds),
    ];
    const region = frame ?? unionBoundsOrNull(pickedBounds) ?? viewportWorld();
    const { inkInRegion, regionMark, wireframePrompt } = await import("../engine/generate");
    const ink = inkInRegion(present, region);
    const cardId = cardIds.size === 1 ? ([...cardIds][0] ?? null) : null;
    const id = await client.postRegionMark(
      regionMark(wireframePrompt(region, ink.length), region, cardId, ink),
    );
    showToast(id ? `Sent wireframe to agent (#${id})` : "Offline — wireframe not sent");
  }, [client, selectionRef, showToast, stateRef, viewportWorld]);

  /** Human 1-click fork: the server places the variant and its lineage edge; SSE skips our own write, so refresh. */
  const onFork = useCallback(
    (cardId: string) => {
      const boardState = stateRef.current;
      void boardState.client.forkCard(cardId).then((newCardId) => {
        if (!newCardId) {
          showToast("Couldn’t fork that card");
          return;
        }
        void boardState.refresh().then(() => setSelection(new Set([newCardId])));
      });
    },
    [setSelection, showToast, stateRef],
  );

  const onDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.some((type) => ["Files", "text/html", "text/uri-list"].includes(type))) event.preventDefault();
  }, []);

  /** Images become image cards; MP4/WebM/MOV become video cards; `.md` / `.markdown` become Markdown cards and `.diff` / `.patch` diff cards. */
  const onDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (readonlyRef.current) return;
      const images = imageFiles(event.dataTransfer.files);
      const videos = videoFiles(event.dataTransfer.files);
      const docs = [...event.dataTransfer.files].flatMap((file) => {
        const kind = docFileKind(file.name);
        return kind ? [{ file, kind }] : [];
      });
      const dropPoint = screenToWorld(cameraRef.current, localPoint(event));
      if (!images.length && !videos.length && !docs.length) {
        const url = droppedImageUrl(event.dataTransfer);
        if (!url) return;
        const img = document.createElement("template").content.ownerDocument.createElement("img");
        img.referrerPolicy = "no-referrer";
        img.src = url;
        img.style.cssText = "display:block;width:100%;height:auto";
        void placeTextCard({ id: snippetId(), kind: "html", title: new URL(url).hostname + " image", content: img.outerHTML }, dropPoint);
        return;
      }
      images.forEach((file, index) => {
        void insertImage(file, { x: dropPoint.x + index * 24, y: dropPoint.y + index * 24 });
      });
      videos.forEach((video, index) => {
        const offset = (images.length + index) * 24;
        void insertVideo(video.file, video.mimeType, {
          x: dropPoint.x + offset,
          y: dropPoint.y + offset,
        });
      });
      for (const { file, kind } of docs) {
        void file.text().then((text) => placeDocCard(kind, text, file.name, dropPoint));
      }
    },
    [cameraRef, insertImage, insertVideo, localPoint, placeDocCard, placeTextCard, readonlyRef],
  );

  const onImageInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const images = imageFiles(event.currentTarget.files);
      const videos = videoFiles(event.currentTarget.files);
      event.currentTarget.value = "";
      for (const file of images) void insertImage(file);
      for (const video of videos) void insertVideo(video.file, video.mimeType);
    },
    [insertImage, insertVideo],
  );

  return {
    connectCards,
    onDialogEmbed,
    placeDiagram,
    placeMermaidCard,
    onDialogSend,
    sendSelectionRequest,
    sendWireframe,
    onFork,
    onDragOver,
    onDrop,
    onImageInputChange,
  };
}
