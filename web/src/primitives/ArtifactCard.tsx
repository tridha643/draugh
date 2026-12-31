import { createPortal } from "react-dom";
import { lazy, memo, Suspense, useEffect, useState, type ReactElement } from "react";
import type { PickedElement } from "../engine/bridge";
import { isSafari } from "../engine/device";
import { shownView } from "../engine/propView";
import { sandboxUrl } from "../engine/server-sync/cardUrls";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import { isOverflowing } from "../engine/sizing";
import type { Card } from "../types";
import { RevisionMenu, ShareMenu } from "./CardMenus";
import { IconButton } from "./icons";
import { heightKey, contentHeights, propsDrafts, scrollStates, watchedAnchorsByCard, anchorRectsByCard, livePalette } from "./liveCardFrames";
import { useCardSnapshot, type CardSnapshots } from "./useCardSnapshot";
import { useLiveFrame } from "./useLiveFrame";
import { useElementTools } from "./useElementTools";
import { useShownProps } from "./useShownProps";

const MarkdownEditor = lazy(() => import("./MarkdownEditor"));
const CardPropsPanel = lazy(() => import("./CardPropsPanel").then((mod) => ({ default: mod.CardPropsPanel })));

interface ArtifactCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly takesWheel?: boolean;
  readonly propsRoom?: number;
  readonly mainRev?: number;
  readonly instances?: number;
  readonly engaged: boolean;
  readonly inspecting: boolean;
  readonly inspected?: boolean;
  readonly client: DeskClient;
  readonly onExpand: (id: string) => void;
  readonly onInspect: (id: string | null, commenting?: boolean) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onMark: (id: string, picked: PickedElement) => void;
  readonly onFork: (id: string) => void;
  readonly onEscape: (id: string) => void;
  readonly onPrompt: (id: string, text: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onApplied: () => void;
  readonly onContentHeight: (id: string, h: number) => void;
  readonly onAnchorLayout?: (id: string, layout: CardAnchorLayout | null) => void;
  readonly dimmed?: "branch" | "search";
  readonly hydrated?: boolean;
  readonly snapshots?: CardSnapshots;
}

export const ArtifactCard = memo(function ArtifactCard({
  card,
  rank,
  selected,
  takesWheel = false,
  propsRoom,
  mainRev,
  instances = 0,
  engaged,
  inspecting,
  inspected,
  client,
  onExpand,
  onInspect,
  onPicked,
  onMark,
  onFork,
  onEscape,
  onPrompt,
  onNotify,
  onApplied,
  onContentHeight,
  onAnchorLayout,
  dimmed,
  hydrated = true,
  snapshots,
}: ArtifactCardProps): ReactElement {
  const key = heightKey(client.board, card.id);
  const [measuredH, setMeasuredH] = useState<number | undefined>(() => contentHeights.get(key));
  const [editingMd, setEditingMd] = useState<Card | null>(null);
  const [atBottom, setAtBottom] = useState(false);
  const [preview, setPreview] = useState<{ rev: number; revision: Revision } | null>(null);
  const past = preview?.rev === card.rev ? preview.revision : null;
  const previewSha = past?.sha ?? null;
  const { props, onProps, previewProps } = useShownProps(card, mainRev, previewSha !== null);
  const tools = useElementTools(card, { client, inspecting, previewing: !!past, onInspect, onPicked, onMark, onApplied, onNotify });
  const { x, y, w, h } = card.frame;
  const overflows = isOverflowing(h, measuredH);
  const png = useCardSnapshot(card, {
    view: snapshots, hydrated, engaged, scrolls: takesWheel && overflows, editing: propsRoom !== undefined && props !== null, liveOnly: inspecting || inspected || previewSha !== null, mainRev,
  });
  const still = isSafari() ? !(engaged || inspecting) : undefined;
  const { hostRef } = useLiveFrame(card, previewSha, { live: png.live, inspecting, inspected, still, mainRev }, {
    onLoaded: png.onLiveLoaded,
    onUnloaded: () => onAnchorLayout?.(card.id, null),
    onUnanswered: onApplied,
    onLayers: png.onLayers,
    onProps,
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
      if (switching || !rev) return tools.pick(picked, switching);
      const view = shownView(rev, props?.spec, propsDrafts.get(card.id));
      tools.pick({ ...picked, element: { ...picked.element, view } }, switching);
    },
    onInspectCancel: () => {
      if (inspecting) onInspect(null);
    },
    onEscape: () => onEscape(card.id),
    onPrompt: (text) => onPrompt(card.id, text),
  });
  const panelHost = propsRoom !== undefined && props ? hostRef.current?.closest(".app") : null;
  const orphaned = card.component !== undefined && mainRev === undefined;

  // why: a page reports its scroll position only once it scrolls, so a page that opens again needs its range set here.
  useEffect(() => {
    const max = measuredH === undefined ? 0 : Math.max(0, Math.ceil(measuredH - h));
    const prev = scrollStates.get(card.id);
    const top = prev ? Math.min(prev.top, max) : 0;
    if (png.live) scrollStates.set(card.id, { top, max });
    setAtBottom(max <= 0 || top >= max - 2);
  }, [card.id, h, measuredH, png.live]);

  // why: the bridge reports only height changes, so a frame that something else resized needs the last height again.
  useEffect(() => {
    const last = contentHeights.get(key);
    if (last !== undefined) onContentHeight(card.id, last);
  }, [card.id, card.frame.w, card.frame.h, card.frame.heightMode, key, onContentHeight]);

  const overflow = overflows && !png.shown;

  return (
    <div
      className="card"
      data-card-id={card.id}
      data-selected={selected || undefined}
      data-editing-md={!!editingMd || undefined}
      data-engaged={engaged || undefined}
      data-inspecting={inspecting || undefined}
      data-overflow={overflow || undefined}
      data-dim={dimmed}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: rank }}
    >
      {panelHost && props && propsRoom !== undefined && !png.chosen && createPortal(
        <Suspense fallback={null}>
          <CardPropsPanel key={`${card.rev}/${mainRev}`} room={propsRoom} card={card} spec={props.spec} instances={instances} client={client} preview={previewProps} onApplied={onApplied} onNotify={onNotify} />
        </Suspense>,
        panelHost,
      )}
      {tools.editor}
      <div className="card-chrome">
        <span className="card-ident">
          <span className="card-label">
            <span className="card-title">{card.title}</span>
            {card.rev <= 1 && <span className="card-rev">v{card.rev}</span>}
          </span>
          {card.rev > 1 && !editingMd && (
            <RevisionMenu card={card} client={client} previewSha={previewSha} onPreview={(revision) => setPreview(revision && { rev: card.rev, revision })} />
          )}
        </span>
        {!editingMd && <span className="card-tools">
          {card.kind === "md" && client.online && !client.readonly && !past && (
            <IconButton icon="pen" label="Edit Markdown" onClick={() => setEditingMd(card)} />
          )}
          {png.available && (
            <IconButton
              icon={png.chosen ? "live" : "image"}
              label={png.chosen ? "Show live artifact" : "Show 2× snapshot"}
              onClick={png.toggle}
            />
          )}
          {tools.buttons}
          <ShareMenu card={card} client={client} getShareUrl={() => sandboxUrl(card, livePalette(), previewSha ?? undefined)} png={png.available} onNotify={onNotify} />
          <IconButton icon="fork" label="Fork variant" onClick={() => onFork(card.id)} />
          <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />
        </span>}
      </div>
      <div className="card-body">
        <div ref={hostRef} className="card-live" style={{ visibility: orphaned || png.hidesLive ? "hidden" : "visible" }} />
        {png.image && !orphaned && <img className="card-png" {...png.image} />}
        {png.unavailable && !orphaned && <p className="card-unavailable">Preview unavailable</p>}
        {orphaned && <p className="card-orphan">Main component “{card.component}” was deleted. Restore it from board history to bring this instance back.</p>}
        {editingMd && (
          <Suspense fallback={null}>
            <MarkdownEditor card={editingMd} currentRev={card.rev} client={client} onApplied={onApplied} onClose={() => setEditingMd(null)} />
          </Suspense>
        )}
        {!editingMd && overflow && !atBottom && <div className="card-overflow-fade" aria-hidden="true" />}
      </div>
    </div>
  );
});
