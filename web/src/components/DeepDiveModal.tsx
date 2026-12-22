import { memo, useRef, useState, type ReactElement, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../host";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import { cardNeighborhood, mainRevOf, type OrderedCard } from "../engine/cardOrder";
import { canDiveInk, diveImageStroke, diveStroke } from "../engine/diveInk";
import { anchorSamplePoint, buildSectionAnchor } from "../engine/sectionAnchor";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import type { Card, InkPoint, InkShape, SectionAnchor } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { currentCardScrollTop, resolveCardAnchor } from "../primitives/liveCardFrames";
import { useImageContent } from "../primitives/ImageCard";
import { PEN_SIZE, useRedPen, useVisitStrokes, type PenState } from "./DeepDivePen";
import { CompareBar, RevisionControls, useCompareSplit, useRevisionView } from "./DeepDiveRevisions";
import { IconButton } from "../primitives/icons";
import { useDeferredClose } from "./motion";
import { useAnchoredInk } from "./DiveAnchoredInk";
import { DiveArtifact } from "./DiveArtifact";
import type { AnchorResolver } from "./DiveFrameStage";
import { type DiveViewport, useSwitcherDismiss, DiveTitle, DiveTools } from "./DiveHeader";
import { useImageLayout } from "./DiveImageStage";
import { diveKindOf, shareUrlOf } from "./diveKind";
import { useDiveFocusTrap } from "./useDiveFocusTrap";
import { useDiveKeys } from "./useDiveKeys";

const newStrokeId = (): string => `ink-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

interface DeepDiveModalProps {
  readonly card: Card;
  readonly ordered: readonly OrderedCard[];
  readonly openMarks?: ReadonlyMap<string, number>;
  readonly anchoredInk?: readonly InkShape[];
  readonly anchorLayout?: CardAnchorLayout;
  readonly palette: Palette;
  readonly client: DeskClient;
  readonly onNavigate: (cardId: string) => void;
  readonly onClose: () => void;
  readonly onStroke: (shape: InkShape) => void;
  readonly onStrokeAnchor: (shapeId: string, cardId: string, anchor: SectionAnchor) => void;
  readonly onUndoStroke: (shapeId: string) => void;
  readonly onMark: (cardId: string, shapeIds: readonly string[]) => void;
  readonly onPrompt: (cardId: string, text: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onReverted: () => void;
}

export const DeepDiveModal = memo(function DeepDiveModal({
  card,
  ordered,
  openMarks,
  anchoredInk,
  anchorLayout,
  palette,
  client,
  onNavigate,
  onClose,
  onStroke,
  onStrokeAnchor,
  onUndoStroke,
  onMark,
  onPrompt,
  onNotify,
  onReverted,
}: DeepDiveModalProps): ReactElement {
  const kind = diveKindOf(card);
  const isImage = kind === "image";
  const isFrame = kind === "frame";
  const view = useRevisionView(client, card, isFrame && !card.srcdoc);
  const split = useCompareSplit();
  const [reverting, setReverting] = useState(false);
  const [viewport, setViewport] = useState<DiveViewport>("desktop");
  const [penOn, setPenOn] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [borrowedStage, setBorrowedStage] = useState(false);
  const [ownAnchorLayout, setOwnAnchorLayout] = useState<CardAnchorLayout | undefined>(undefined);

  const image = useImageContent(card);
  const canPen = canDiveInk(card) && !client.readonly;

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const artifactRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const ownResolverRef = useRef<AnchorResolver | null>(null);

  const strokes = useVisitStrokes(card.id, onMark, onUndoStroke);
  const { imageLayout, measureImage } = useImageLayout(card, isImage, imgRef);
  const ink = useAnchoredInk({ anchoredInk, card, isImage, borrowedStage, anchorLayout, ownAnchorLayout });

  const addStroke = (points: InkPoint[]): void => {
    const id = newStrokeId();
    const seed = Math.floor(Math.random() * 2 ** 31);
    const onImage = isImage ? measureImage() : null;
    if (isImage && !onImage) return;
    const scrollTop = borrowedStage ? currentCardScrollTop(card.id) : (ownAnchorLayout?.scrollTop ?? 0);
    const shape = onImage ? diveImageStroke(card.id, points, onImage.from, onImage.to, id, seed, PEN_SIZE) : diveStroke(card, points, scrollTop, id, seed, PEN_SIZE);
    onStroke(shape);
    strokes.add(id);
    if (shape.sectionAnchor) pinStroke(shape, id);
  };
  const pinStroke = (shape: InkShape, id: string): void => {
    const host = artifactRef.current;
    const sample = anchorSamplePoint(shape, { ...card.frame, w: host?.clientWidth || card.frame.w, h: host?.clientHeight || card.frame.h });
    const resolving = borrowedStage ? resolveCardAnchor(card.id, sample) : (ownResolverRef.current?.(sample) ?? Promise.resolve(null));
    void resolving.then((res) => {
      if (!res?.selector || !res.rect) return;
      onStrokeAnchor(id, card.id, buildSectionAnchor(shape, card.frame, { selector: res.selector, textSnippet: res.textSnippet, rect: res.rect, scrollTop: res.scrollTop }));
    });
  };
  const pen = useRedPen(penOn && canPen, addStroke);

  const penState: PenState | null = canPen ? { ...pen, on: penOn, undoable: strokes.undoable, onToggle: () => setPenOn((v) => !v), onUndo: () => void strokes.undo() } : null;

  const nav = cardNeighborhood(ordered, card.id);
  const shareUrl = shareUrlOf(card, kind, image, palette, view.rev?.sha);

  const navigateTo = (nextId: string, pushHistory = true): void => {
    if (nextId === card.id) return;
    if (pushHistory) setHistory((h) => (h.at(-1) === card.id ? h : [...h.slice(-24), card.id]));
    view.reset();
    setPickerOpen(false);
    if (stageRef.current) stageRef.current.scrollTop = 0;
    onNavigate(nextId);
  };

  const goBack = (): void => {
    const prevId = history.at(-1);
    if (!prevId) return;
    setHistory((h) => h.slice(0, -1));
    navigateTo(prevId, false);
  };

  const [leaving, deferClose] = useDeferredClose();
  const close = (): void => deferClose(onClose);

  const scrollArtifact = (dy: number): void => {
    if (!isFrame) return stageRef.current?.scrollBy({ top: dy });
    for (const frame of stageRef.current?.querySelectorAll("iframe") ?? []) {
      frame.contentWindow?.postMessage({ type: "desk:scroll", dy }, "*");
    }
  };

  useDiveFocusTrap(rootRef);

  const revert = (target: Revision): void => {
    if (!window.confirm(`Revert “${card.title}” to ${target.label}?\n\nThis writes ${target.label}'s content as a new version. No history is lost.`)) return;
    setReverting(true);
    void client.revertCard(card.id, target.sha).then((ok) => {
      setReverting(false);
      onNotify(ok ? `Reverted ${card.title} to ${target.label}` : `Couldn’t revert to ${target.label}`);
      if (ok) onReverted();
    });
  };

  const onStageWheel = (e: ReactWheelEvent<HTMLDivElement>): void => {
    if (!isFrame || e.deltaY === 0) return;
    const pageH = stageRef.current?.clientHeight || window.innerHeight;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * pageH : e.deltaY;
    scrollArtifact(dy);
  };

  useSwitcherDismiss(pickerOpen, switcherRef, setPickerOpen);
  useDiveKeys(
    {
      close,
      closePicker: () => setPickerOpen(false),
      navigateTo,
      goBack,
      undoStroke: strokes.undo,
      scrollArtifact,
      pickerOpen,
      nav,
    },
    rootRef,
    card,
  );

  const modal = (
    <div ref={rootRef} className="dive" role="dialog" aria-modal="true" aria-label={`${card.title} deep dive`} data-leaving={leaving || undefined} inert={leaving}>
      <div className="dive-backdrop" onClick={close} />
      <div className="dive-panel" data-viewport={viewport}>
        <header className="dive-head">
          {history.length > 0 && <IconButton icon="back" label="Back to previous card (Alt+←)" onClick={goBack} />}
          <DiveTitle card={card} ordered={ordered} openMarks={openMarks} nav={nav} pickerOpen={pickerOpen} setPickerOpen={setPickerOpen} switcherRef={switcherRef} navigateTo={navigateTo} />
          <RevisionControls view={view} isFrame={isFrame} online={client.online} reverting={reverting} onRevert={revert} />
          <span className="dive-spacer" />
          <DiveTools
            kind={kind}
            viewport={viewport}
            setViewport={setViewport}
            pen={penState}
            card={card}
            client={client}
            shareUrl={shareUrl}
            onNotify={onNotify}
            onClose={close}
          />
        </header>
        {view.compare && <CompareBar pair={view.compare} split={split} />}
        <div ref={stageRef} className="dive-stage" onWheel={onStageWheel}>
          <DiveArtifact
            artifactRef={artifactRef}
            kind={kind}
            card={card}
            palette={palette}
            image={image}
            imgRef={imgRef}
            onImageLayout={() => void measureImage()}
            view={view}
            split={split}
            ink={ink}
            imageLayout={imageLayout}
            stage={{ mainRev: mainRevOf(ordered.map((item) => item.card), card), onOwnAnchorLayout: setOwnAnchorLayout, onBorrowedChange: setBorrowedStage, onPrompt: (text) => onPrompt(card.id, text), resolverRef: ownResolverRef }}
            pen={penState}
          />
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? modal : createPortal(modal, portalTarget());
});
