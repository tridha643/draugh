import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../host";
import { parseBridgeMessage, runBridgeMessage } from "../engine/bridge";
import { isCommitSha, sandboxUrl, type DeskClient, type Revision } from "../engine/boardSync";
import { cardNeighborhood, type OrderedCard } from "../engine/cardOrder";
import { withPalette } from "../engine/fallbackBoard";
import { resolveShapeForDeepDive, watchListForCard, type CardAnchorLayout, type WatchedAnchor } from "../engine/sectionAnchor";
import type { Card, InkPoint, InkShape, Palette } from "../types";
import { borrowLiveFrame, canBorrowLiveFrame } from "../primitives/ArtifactCard";
import { useXPost, XReader } from "../primitives/XPostCard";
import { InkShapeView, strokePath } from "../primitives/InkLayer";
import { ShareMenu } from "./CardMenus";
import { CardPickerMenu } from "./CardNavigator";
import { Icon, IconButton } from "./icons";
import { useDeferredClose } from "./motion";

type ViewportMode = "desktop" | "mobile";
const PEN_SIZE = 5;
const FOCUSABLE = "button:not([disabled]), a[href], video[controls]";

/**
 * Modal focus: moves to Close on open, Tab cycles through the dialog's own controls (never the page behind,
 * never into the artifact, which takes focus by click), and focus returns to whatever opened it on close.
 */
function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("[data-dive-close] button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      const stops = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = stops[0];
      const last = stops.at(-1);
      if (e.key !== "Tab" || !first || !last) return;
      const at = document.activeElement;
      const inside = at instanceof HTMLElement && stops.includes(at);
      if (inside && at !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [ref]);
}

interface DeepDiveModalProps {
  readonly card: Card;
  readonly ordered: readonly OrderedCard[];
  readonly openMarks?: ReadonlyMap<string, number>;
  /** Canvas shapes anchored to DOM sections of this card; rendered live over the Deep Dive artifact. */
  readonly anchoredInk?: readonly InkShape[];
  /** Live anchor layout reported by the borrowed canvas iframe. */
  readonly anchorLayout?: CardAnchorLayout;
  readonly palette: Palette;
  readonly client: DeskClient;
  readonly onNavigate: (cardId: string) => void;
  readonly onClose: () => void;
  readonly onMark: (cardId: string, shapes: InkShape[], viewport: ViewportMode) => void;
  /** An earlier revision shown in its own iframe called `sendPrompt(text)`. */
  readonly onPrompt: (cardId: string, text: string) => void;
  /** One-line outcome of a share, export, or revert. */
  readonly onNotify: (text: string) => void;
  /** A revert landed; our own write is not echoed over SSE, so the board must refetch. */
  readonly onReverted: () => void;
}

/** Revisions oldest → newest (`v1 … vN`), keyed by `card.id:card.rev` so switching cards never flashes stale pills. */
function useRevisions(client: DeskClient, card: Card): Revision[] {
  const key = `${card.id}:${card.rev}`;
  const [state, setState] = useState<{ key: string; revs: Revision[] }>({ key: "", revs: [] });
  useEffect(() => {
    let alive = true;
    void client.cardHistory(card).then((revs) => {
      if (alive) setState({ key, revs });
    });
    return () => {
      alive = false;
    };
  }, [client, card.id, card.rev, key]);
  return state.key === key ? state.revs : [];
}

/** Full-stage X reader: byline, full text, media, quote, and the whole X Article as formatted Markdown. */
function XStage({ card }: { readonly card: Card }): ReactElement {
  const post = useXPost(card);
  return <div className="dive-x">{post ? <XReader post={post} full /> : <p className="x-pending">Loading {card.title}…</p>}</div>;
}

/** Latest revision borrows the board's live iframe (state intact); older revisions or no moveBefore get their own. */
function Stage({
  card,
  palette,
  revSha,
  latest,
  watchedAnchors,
  onOwnAnchorLayout,
  onBorrowedChange,
  onPrompt,
}: {
  card: Card;
  palette: Palette;
  revSha: string | null;
  latest: boolean;
  watchedAnchors: readonly WatchedAnchor[];
  onOwnAnchorLayout: (layout: CardAnchorLayout) => void;
  onBorrowedChange: (borrowed: boolean) => void;
  onPrompt: (text: string) => void;
}): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageKey = `${card.id}:${latest ? "live" : "rev"}`;
  const [outcome, setOutcome] = useState<{ readonly key: string; readonly borrowed: boolean } | null>(null);
  const ownRef = useRef<HTMLIFrameElement>(null);
  const watchedRef = useRef(watchedAnchors);
  watchedRef.current = watchedAnchors;
  const ownRectsRef = useRef<CardAnchorLayout["rects"]>({});
  const onOwnAnchorLayoutRef = useRef(onOwnAnchorLayout);
  onOwnAnchorLayoutRef.current = onOwnAnchorLayout;
  const onPromptRef = useRef(onPrompt);
  onPromptRef.current = onPrompt;

  // Check synchronously before mount so borrowing a live iframe never mounts and aborts a throwaway fallback iframe.
  const borrowed = latest && (outcome?.key === stageKey ? outcome.borrowed : canBorrowLiveFrame(card.id));

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!latest || !host) {
      setOutcome({ key: stageKey, borrowed: false });
      onBorrowedChange(false);
      return;
    }
    const restore = borrowLiveFrame(card.id, host);
    const isBorrowed = restore !== null;
    setOutcome({ key: stageKey, borrowed: isBorrowed });
    onBorrowedChange(isBorrowed);
    return () => {
      restore?.();
      onBorrowedChange(false);
    };
  }, [card.id, latest, stageKey, onBorrowedChange]);

  useEffect(() => {
    if (borrowed) return;
    ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedAnchors }, "*");
  }, [borrowed, watchedAnchors]);

  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const own = ownRef.current?.contentWindow;
      const fromOwn = own !== undefined && own !== null && e.source === own;
      const msg = fromOwn ? parseBridgeMessage(e.data) : null;
      if (!msg) return;
      if (msg.kind === "anchor-rects") {
        ownRectsRef.current = msg.rects;
        onOwnAnchorLayoutRef.current({ scrollTop: msg.scrollTop, rects: msg.rects });
      } else if (msg.kind === "scroll-state") {
        onOwnAnchorLayoutRef.current({ scrollTop: msg.top, rects: ownRectsRef.current });
      } else if (msg.kind === "prompt") {
        onPromptRef.current(msg.text);
      } else {
        runBridgeMessage(msg, () => undefined);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const showOwn = !borrowed;
  const srcdoc = card.srcdoc ? withPalette(card.srcdoc, palette) : undefined;
  return (
    <div ref={hostRef} className="dive-frame-host">
      {showOwn && (
        <iframe
          key={`${card.id}:${latest ? "live" : (revSha ?? "live")}`}
          ref={ownRef}
          className="artifact-frame artifact-frame--live"
          title={card.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={srcdoc ? undefined : sandboxUrl(card, palette, latest ? undefined : (revSha ?? undefined))}
          srcDoc={srcdoc}
          onLoad={() => {
            if (watchedRef.current.length > 0) {
              ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedRef.current }, "*");
            }
          }}
        />
      )}
    </div>
  );
}

const CommittedDiveStrokes = memo(function CommittedDiveStrokes({ strokes }: { readonly strokes: readonly InkShape[] }): ReactElement {
  return (
    <>
      {strokes.map((s) => (s.kind === "stroke" ? <path key={s.id} d={strokePath(s.points, s.size)} /> : null))}
    </>
  );
});

function useRedPen(active: boolean) {
  const [strokes, setStrokes] = useState<InkShape[]>([]);
  const draftPathRef = useRef<SVGPathElement>(null);
  const draftPointsRef = useRef<InkPoint[] | null>(null);
  const rafRef = useRef<number | null>(null);

  const flushDraft = () => {
    rafRef.current = null;
    const el = draftPathRef.current;
    const pts = draftPointsRef.current;
    if (!el) return;
    if (!pts || pts.length === 0) {
      el.removeAttribute("d");
      return;
    }
    const d = strokePath(pts, PEN_SIZE);
    if (d) el.setAttribute("d", d);
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const local = (e: ReactPointerEvent<SVGSVGElement>): InkPoint => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0.5];
  };

  const handlers = active
    ? {
        onPointerDown: (e: ReactPointerEvent<SVGSVGElement>) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draftPointsRef.current = [local(e)];
          flushDraft();
        },
        onPointerMove: (e: ReactPointerEvent<SVGSVGElement>) => {
          const pts = draftPointsRef.current;
          if (!pts) return;
          pts.push(local(e));
          if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushDraft);
        },
        onPointerUp: () => {
          const pts = draftPointsRef.current;
          draftPointsRef.current = null;
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
          draftPathRef.current?.removeAttribute("d");
          if (pts && pts.length > 1) {
            setStrokes((s) => [...s, { id: `dive-${Date.now()}-${s.length}`, kind: "stroke", seed: s.length + 1, size: PEN_SIZE, points: pts }]);
          }
        },
      }
    : {};
  const clear = (): void => {
    draftPointsRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    draftPathRef.current?.removeAttribute("d");
    setStrokes([]);
  };
  return { strokes, draftPathRef, handlers, clear };
}

/** Pure human Artifact Deep Dive: one 44px header (switcher, revisions, tools) over the live artifact and a red pen. */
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
  onMark,
  onPrompt,
  onNotify,
  onReverted,
}: DeepDiveModalProps): ReactElement {
  const revisions = useRevisions(client, card);
  // Keyed by card and `rev`, so a revert (a new revision) or another card lands back on the latest.
  const [revPick, setRevPick] = useState<{ readonly key: string; readonly index: number } | null>(null);
  const revKey = `${card.id}:${card.rev}`;
  const revIndex = revPick?.key === revKey ? revPick.index : null;
  const [reverting, setReverting] = useState(false);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [penOn, setPenOn] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [borrowedStage, setBorrowedStage] = useState(false);
  const [ownAnchorLayout, setOwnAnchorLayout] = useState<CardAnchorLayout | undefined>(undefined);
  const pen = useRedPen(penOn);
  const strokesRef = useRef(pen.strokes);
  strokesRef.current = pen.strokes;

  const watchedAnchors = useMemo(() => (anchoredInk ? watchListForCard(anchoredInk, card.id) : []), [anchoredInk, card.id]);
  const activeAnchorLayout = borrowedStage ? anchorLayout : ownAnchorLayout;
  const resolvedDiveInk = useMemo(() => {
    if (!anchoredInk || anchoredInk.length === 0) return [];
    const out: InkShape[] = [];
    for (const s of anchoredInk) {
      if (s.cardId !== card.id) continue;
      const resolved = resolveShapeForDeepDive(s, activeAnchorLayout);
      if (resolved) out.push(resolved);
    }
    return out;
  }, [anchoredInk, card.id, activeAnchorLayout]);

  const isX = card.kind === "x-post";
  const nav = cardNeighborhood(ordered, card.id);
  const multiCard = nav.total > 1;
  const latestIndex = revisions.length - 1;
  const current = revIndex ?? latestIndex;
  const rev = revisions[current];
  const xUrl = isX ? (card.x?.url ?? `https://x.com/i/status/${card.id.replace(/^x-/, "")}`) : undefined;
  const shareUrl = xUrl ?? sandboxUrl(card, palette, rev?.sha);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);

  const flushMarks = (): void => {
    if (strokesRef.current.length) {
      onMark(card.id, strokesRef.current, viewport);
      pen.clear();
    }
  };

  const navigateTo = (nextId: string, pushHistory = true): void => {
    if (nextId === card.id) return;
    flushMarks();
    if (pushHistory) setHistory((h) => (h.at(-1) === card.id ? h : [...h.slice(-24), card.id]));
    setRevPick(null);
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
  const close = (): void => {
    flushMarks();
    deferClose(onClose);
  };

  const actionsRef = useRef({ close, navigateTo, goBack, pickerOpen, prev: nav.prev, next: nav.next, parent: nav.parent, firstChild: nav.children[0] ?? null });
  actionsRef.current = { close, navigateTo, goBack, pickerOpen, prev: nav.prev, next: nav.next, parent: nav.parent, firstChild: nav.children[0] ?? null };

  useFocusTrap(rootRef);

  const viewingOlder = revisions.length > 0 && current !== latestIndex;
  const canRevert = !isX && viewingOlder && rev !== undefined && client.online && isCommitSha(rev.sha);
  const revert = (target: Revision): void => {
    if (!window.confirm(`Revert “${card.title}” to ${target.label}?\n\nThis writes ${target.label}'s content as a new version. No history is lost.`)) return;
    setReverting(true);
    void client.revertCard(card.id, target.sha).then((ok) => {
      setReverting(false);
      onNotify(ok ? `Reverted ${card.title} to ${target.label}` : `Couldn’t revert to ${target.label}`);
      if (ok) onReverted();
    });
  };

  /** Forward wheel events that hit the stage margins (mobile viewport) or red-pen overlay into the iframe. */
  const onStageWheel = (e: ReactWheelEvent<HTMLDivElement>): void => {
    if (isX || e.deltaY === 0) return;
    const frame = stageRef.current?.querySelector("iframe");
    if (!frame?.contentWindow) return;
    const pageH = stageRef.current?.clientHeight || window.innerHeight;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * pageH : e.deltaY;
    frame.contentWindow.postMessage({ type: "desk:scroll", dy }, "*");
  };

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (e: PointerEvent): void => {
      if (switcherRef.current && e.target instanceof Node && !switcherRef.current.contains(e.target)) setPickerOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [pickerOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        if (actionsRef.current.pickerOpen) {
          setPickerOpen(false);
          return;
        }
        actionsRef.current.close();
        return;
      }
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        actionsRef.current.goBack();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.key === "[" || e.key === "ArrowLeft") && actionsRef.current.prev) {
        e.preventDefault();
        actionsRef.current.navigateTo(actionsRef.current.prev.card.id);
      } else if ((e.key === "]" || e.key === "ArrowRight") && actionsRef.current.next) {
        e.preventDefault();
        actionsRef.current.navigateTo(actionsRef.current.next.card.id);
      } else if (e.key === "ArrowUp" && actionsRef.current.parent) {
        e.preventDefault();
        actionsRef.current.navigateTo(actionsRef.current.parent.card.id);
      } else if (e.key === "ArrowDown" && actionsRef.current.firstChild) {
        e.preventDefault();
        actionsRef.current.navigateTo(actionsRef.current.firstChild.card.id);
      }
    };
    // Escape pressed inside the artifact never reaches this window; its bridge forwards it as `desk:escape`.
    const onMessage = (e: MessageEvent): void => {
      const frames = [...(rootRef.current?.querySelectorAll("iframe") ?? [])];
      if (frames.some((f) => f.contentWindow === e.source) && parseBridgeMessage(e.data)?.kind === "escape") actionsRef.current.close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  const modal = (
    <div ref={rootRef} className="dive" role="dialog" aria-modal="true" aria-label={`${card.title} deep dive`} data-leaving={leaving || undefined} inert={leaving}>
      <div className="dive-backdrop" onClick={close} />
      <div className="dive-panel" data-viewport={viewport}>
        <header className="dive-head">
          {history.length > 0 && <IconButton icon="back" label="Back to previous card (Alt+←)" onClick={goBack} />}
          {multiCard && (
            <div ref={switcherRef} className="dive-switcher">
              <IconButton icon="prev" label="Previous card ([)" disabled={!nav.prev} onClick={() => nav.prev && navigateTo(nav.prev.card.id)} />
              <button
                type="button"
                className="dive-title-btn"
                title={card.title}
                aria-haspopup="menu"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((v) => !v)}
              >
                <span className="dive-title-btn__text">{card.title}</span>
                <span className="dive-title-btn__count">
                  {nav.index + 1}/{nav.total}
                </span>
                <Icon name="tuck" size={14} />
              </button>
              <IconButton icon="next" label="Next card (])" disabled={!nav.next} onClick={() => nav.next && navigateTo(nav.next.card.id)} />
              {pickerOpen && <CardPickerMenu ordered={ordered} activeId={card.id} openMarks={openMarks} onSelect={(id) => navigateTo(id)} onClose={() => setPickerOpen(false)} />}
            </div>
          )}
          {!multiCard && (
            <h2 className="dive-title" title={card.title}>
              {card.title}
            </h2>
          )}
          <nav className="dive-revs" aria-label="Revisions">
            {!isX && revisions.map((r, i) => (
              <button
                key={r.sha}
                type="button"
                className="rev-pill"
                data-active={i === current || undefined}
                title={r.at ? `${r.label} · ${r.at}` : r.label}
                aria-pressed={i === current}
                onClick={() => setRevPick({ key: revKey, index: i })}
              >
                {r.label}
              </button>
            ))}
            {canRevert && (
              <button type="button" className="dive-revert" disabled={reverting} onClick={() => revert(rev)}>
                Revert to this version
              </button>
            )}
          </nav>
          <span className="dive-spacer" />
          {!isX && (
            <>
              <IconButton icon="desktop" label="Desktop viewport" active={viewport === "desktop"} onClick={() => setViewport("desktop")} />
              <IconButton icon="mobile" label="Mobile viewport" active={viewport === "mobile"} onClick={() => setViewport("mobile")} />
              <span className="dock-rule" aria-hidden="true" />
            </>
          )}
          <IconButton icon="redpen" label={penOn ? "Stop drawing" : "Red pen"} active={penOn} className="icon-btn--pen" onClick={() => setPenOn((v) => !v)} />
          <ShareMenu card={card} client={client} getShareUrl={() => shareUrl} urlNoun={isX ? "post" : "artifact"} png={!isX && !card.srcdoc} onNotify={onNotify} />
          <span data-dive-close="">
            <IconButton icon="close" label="Close (Esc)" onClick={close} />
          </span>
        </header>
        <div ref={stageRef} className="dive-stage" onWheel={onStageWheel}>
          <div className="dive-artifact" data-kind={isX ? "x-post" : "frame"}>
            {isX ? (
              <XStage card={card} />
            ) : (
              <Stage
                card={card}
                palette={palette}
                revSha={rev?.sha ?? null}
                latest={revIndex === null || (revisions.length > 0 && current === latestIndex)}
                watchedAnchors={watchedAnchors}
                onOwnAnchorLayout={setOwnAnchorLayout}
                onBorrowedChange={setBorrowedStage}
                onPrompt={(text) => onPrompt(card.id, text)}
              />
            )}
            {resolvedDiveInk.length > 0 && (
              <svg className="dive-anchored-ink" aria-hidden="true">
                {resolvedDiveInk.map((s) => (
                  <InkShapeView key={s.id} shape={s} />
                ))}
              </svg>
            )}
            <svg className="dive-ink" data-pen={penOn || undefined} aria-hidden={!penOn} {...pen.handlers}>
              <CommittedDiveStrokes strokes={pen.strokes} />
              <path ref={pen.draftPathRef} />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? modal : createPortal(modal, portalTarget());
});
