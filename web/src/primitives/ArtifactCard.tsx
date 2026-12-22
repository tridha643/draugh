import { createPortal } from "react-dom";
import { CardPropsPanel } from "../components/CardPropsPanel";
import type { CardProps, PropValues } from "../engine/cardProps";
import { memo, useCallback, useEffect, useState, type ReactElement } from "react";
import type { PickedElement } from "../engine/bridge";
import { cardPngUrl, sandboxUrl } from "../engine/server-sync/cardUrls";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import { isOverflowing } from "../engine/sizing";
import type { Card } from "../types";
import { RevisionMenu, ShareMenu } from "../components/CardMenus";
import { IconButton } from "../components/icons";
import { heightKey, contentHeights, propsDrafts, scrollStates, watchedAnchorsByCard, anchorRectsByCard, livePalette } from "./liveCardFrames";
import { useLiveFrame } from "./useLiveFrame";

interface ArtifactCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly propsRoom?: number;
  readonly engaged: boolean;
  readonly inspecting: boolean;
  readonly client: DeskClient;
  readonly onExpand: (id: string) => void;
  readonly onInspect: (id: string | null) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onFork: (id: string) => void;
  readonly onEscape: (id: string) => void;
  readonly onPrompt: (id: string, text: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onApplied: () => void;
  readonly onContentHeight: (id: string, h: number) => void;
  readonly onAnchorLayout?: (id: string, layout: CardAnchorLayout) => void;
  readonly dimmed?: "branch" | "search";
  readonly hydrated?: boolean;
}

export const LOD_ZOOM = 0.3;

export const ArtifactCard = memo(function ArtifactCard({
  card,
  rank,
  selected,
  propsRoom,
  engaged,
  inspecting,
  client,
  onExpand,
  onInspect,
  onPicked,
  onFork,
  onEscape,
  onPrompt,
  onNotify,
  onApplied,
  onContentHeight,
  onAnchorLayout,
  dimmed,
  hydrated = true,
}: ArtifactCardProps): ReactElement {
  const key = heightKey(client.board, card.id);
  const [forcePng, setForcePng] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  const [pngLoaded, setPngLoaded] = useState(false);
  const [measuredH, setMeasuredH] = useState<number | undefined>(() => contentHeights.get(key));
  const [atBottom, setAtBottom] = useState(false);
  const [preview, setPreview] = useState<{ rev: number; revision: Revision } | null>(null);
  const past = preview?.rev === card.rev ? preview.revision : null;
  const previewSha = past?.sha ?? null;
  const [manifest, setManifest] = useState<{ rev: number; declaration: string; spec: CardProps } | null>(null);
  const props = manifest?.rev === card.rev && previewSha === null ? manifest : null;
  const { hostRef, frameRef } = useLiveFrame(card, previewSha, hydrated, {
    onProps: (declaration, spec) => {
      if (previewSha !== null || card.kind !== "html") return;
      setManifest({ rev: card.rev, declaration, spec });
    },
    onHeight: (h) => {
      setMeasuredH(h);
      if (previewSha !== null || propsDrafts.get(card.id)?.rev === card.rev) return;
      contentHeights.set(key, h);
      onContentHeight(card.id, h);
    },
    onScrollState: (top, max) => {
      scrollStates.set(card.id, { top, max });
      setAtBottom(max <= 0 || top >= max - 2);
      if (watchedAnchorsByCard.has(card.id)) {
        onAnchorLayout?.(card.id, { scrollTop: top, rects: anchorRectsByCard.get(card.id) ?? {} });
      }
    },
    onAnchorRects: (scrollTop, rects) => {
      anchorRectsByCard.set(card.id, rects);
      onAnchorLayout?.(card.id, { scrollTop, rects });
    },
    onPicked: (picked, switching) => {
      const rev = past ? past.rev : card.rev;
      if (switching || !rev) return onPicked(card.id, picked);
      const draft = propsDrafts.get(card.id);
      const values = props && draft?.rev === rev ? draft.values : props?.spec.values ?? {};
      const view = { rev, props: values };
      onPicked(card.id, { ...picked, element: { ...picked.element, view } });
    },
    onInspectCancel: () => onInspect(null),
    onEscape: () => onEscape(card.id),
    onPrompt: (text) => onPrompt(card.id, text),
  });
  const previewProps = useCallback((values: PropValues) => {
    if (!props) return;
    const { rev, declaration, spec } = props;
    if (spec.controls.some(c => values[c.key] !== spec.values[c.key])) propsDrafts.set(card.id, { rev, declaration, values });
    else propsDrafts.delete(card.id);
    frameRef.current?.contentWindow?.postMessage({ type: "desk:props", declaration, values }, "*");
  }, [card.id, frameRef, props]);
  const panelHost = propsRoom !== undefined && props ? hostRef.current?.closest(".app") : null;
  const hasPng = !card.srcdoc && !pngFailed;
  const showPng = hasPng && !inspecting && forcePng && previewSha === null;
  const hideLive = showPng && pngLoaded;
  const canInspect = card.kind === "html";
  const { x, y, w, h } = card.frame;

  useEffect(() => {
    setPngLoaded(false);
  }, [card.rev, forcePng]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "desk:inspect", enabled: inspecting }, "*");
  }, [frameRef, inspecting]);

  useEffect(() => {
    const max = measuredH === undefined ? 0 : Math.max(0, Math.ceil(measuredH - h));
    const prev = scrollStates.get(card.id);
    const top = prev ? Math.min(prev.top, max) : 0;
    scrollStates.set(card.id, { top, max });
    setAtBottom(max <= 0 || top >= max - 2);
  }, [card.id, h, measuredH]);

  // why: the bridge reports only height changes, so a frame that something else resized needs the last height again.
  useEffect(() => {
    const last = contentHeights.get(key);
    if (last !== undefined) onContentHeight(card.id, last);
  }, [card.id, card.frame.w, card.frame.h, card.frame.heightMode, key, onContentHeight]);

  const overflow = isOverflowing(h, measuredH) && !showPng;

  return (
    <div
      className="card"
      data-card-id={card.id}
      data-selected={selected || undefined}
      data-engaged={engaged || undefined}
      data-inspecting={inspecting || undefined}
      data-overflow={overflow || undefined}
      data-dim={dimmed}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      {panelHost && props && propsRoom !== undefined && !showPng && createPortal(
        <CardPropsPanel key={card.rev} room={propsRoom} card={card} spec={props.spec} client={client} preview={previewProps} onApplied={onApplied} onNotify={onNotify} />,
        panelHost,
      )}
      <div className="card-chrome">
        <span className="card-ident">
          <span className="card-label">
            <span className="card-title">{card.title}</span>
            {card.rev <= 1 && <span className="card-rev">v{card.rev}</span>}
          </span>
          {card.rev > 1 && (
            <RevisionMenu card={card} client={client} previewSha={previewSha} onPreview={(revision) => setPreview(revision && { rev: card.rev, revision })} />
          )}
        </span>
        <span className="card-tools">
          {hasPng && (
            <IconButton
              icon={showPng ? "live" : "image"}
              label={showPng ? "Show live artifact" : "Show 2× snapshot"}
              onClick={() => setForcePng((v) => !v)}
            />
          )}
          {canInspect && (
            <IconButton
              icon="inspect"
              label={inspecting ? "Stop inspecting" : "Inspect element"}
              active={inspecting}
              onClick={() => onInspect(inspecting ? null : card.id)}
            />
          )}
          <ShareMenu card={card} client={client} getShareUrl={() => sandboxUrl(card, livePalette(), previewSha ?? undefined)} png={hasPng} onNotify={onNotify} />
          <IconButton icon="fork" label="Fork variant" onClick={() => onFork(card.id)} />
          <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />
        </span>
      </div>
      <div className="card-body">
        <div ref={hostRef} className="card-live" style={{ visibility: hideLive ? "hidden" : "visible" }} />
        {showPng && (
          <img
            className="card-png"
            src={cardPngUrl(card)}
            alt={`${card.title} snapshot`}
            draggable={false}
            onLoad={() => setPngLoaded(true)}
            onError={() => setPngFailed(true)}
          />
        )}
        {overflow && !atBottom && <div className="card-overflow-fade" aria-hidden="true" />}
      </div>
    </div>
  );
});
