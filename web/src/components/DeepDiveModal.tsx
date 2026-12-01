import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { parseBridgeMessage, runBridgeMessage } from "../engine/bridge";
import { sandboxUrl, type DeskClient, type Revision } from "../engine/boardSync";
import { withPalette } from "../engine/fallbackBoard";
import type { Card, InkPoint, InkShape, Palette } from "../types";
import { borrowLiveFrame, contentHeights } from "../primitives/ArtifactCard";
import { useXPost, XReader } from "../primitives/XPostCard";
import { strokePath } from "../primitives/InkLayer";
import { IconButton } from "./icons";

type ViewportMode = "desktop" | "mobile";
const PEN_SIZE = 5;

interface DeepDiveModalProps {
  readonly card: Card;
  readonly palette: Palette;
  readonly client: DeskClient;
  readonly onClose: () => void;
  readonly onMark: (cardId: string, shapes: InkShape[], viewport: ViewportMode) => void;
}

/** Revisions oldest → newest (`v1 … vN`), so the last index is always the latest. */
function useRevisions(client: DeskClient, card: Card): Revision[] {
  const [revs, setRevs] = useState<Revision[]>([]);
  useEffect(() => {
    let alive = true;
    void client.cardHistory(card).then((r) => alive && setRevs(r));
    return () => {
      alive = false;
    };
  }, [client, card.id, card.rev]);
  return revs;
}

/** Full-stage X reader: byline, full text, media, quote, and the whole X Article as formatted Markdown. */
function XStage({ card }: { readonly card: Card }): ReactElement {
  const post = useXPost(card);
  return <div className="dive-x">{post ? <XReader post={post} full /> : <p className="x-pending">Loading {card.title}…</p>}</div>;
}

/** Latest revision borrows the board's live iframe (state intact); older revisions or no moveBefore get their own. */
function Stage({ card, palette, revSha, latest }: { card: Card; palette: Palette; revSha: string | null; latest: boolean }): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const [borrowed, setBorrowed] = useState(false);
  const [height, setHeight] = useState(() => contentHeights.get(card.id) ?? 0);
  const ownRef = useRef<HTMLIFrameElement>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!latest || !host) return;
    const restore = borrowLiveFrame(card.id, host);
    setBorrowed(restore !== null);
    return () => {
      restore?.();
      setBorrowed(false);
    };
  }, [card.id, latest]);

  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const own = ownRef.current?.contentWindow;
      const fromOwn = own !== undefined && own !== null && e.source === own;
      const msg = fromOwn ? parseBridgeMessage(e.data) : null;
      if (msg) runBridgeMessage(msg, setHeight);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const showOwn = !borrowed;
  const srcdoc = card.srcdoc ? withPalette(card.srcdoc, palette) : undefined;
  return (
    <div ref={hostRef} className="dive-frame-host" style={height > 0 && showOwn ? { minHeight: height } : undefined}>
      {showOwn && (
        <iframe
          ref={ownRef}
          className="artifact-frame artifact-frame--live"
          title={card.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={srcdoc ? undefined : sandboxUrl(card, palette, revSha ?? undefined)}
          srcDoc={srcdoc}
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
  return { strokes, draftPathRef, handlers };
}

/** Pure human Artifact Deep Dive: one 44px icon header over the live artifact and a red pen. No code, no linter. */
export const DeepDiveModal = memo(function DeepDiveModal({ card, palette, client, onClose, onMark }: DeepDiveModalProps): ReactElement {
  const revisions = useRevisions(client, card);
  const [revIndex, setRevIndex] = useState<number | null>(null);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [penOn, setPenOn] = useState(false);
  const pen = useRedPen(penOn);
  const strokesRef = useRef(pen.strokes);
  strokesRef.current = pen.strokes;

  const isX = card.kind === "x-post";
  const latestIndex = revisions.length - 1;
  const current = revIndex ?? latestIndex;
  const rev = revisions[current];
  const xUrl = isX ? (card.x?.url ?? `https://x.com/i/status/${card.id.replace(/^x-/, "")}`) : undefined;
  const shareUrl = xUrl ?? sandboxUrl(card, palette, rev?.sha);

  const close = (): void => {
    if (strokesRef.current.length) onMark(card.id, strokesRef.current, viewport);
    onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="dive" role="dialog" aria-modal="true" aria-label={`${card.title} deep dive`}>
      <div className="dive-backdrop" onClick={close} />
      <div className="dive-panel" data-viewport={viewport}>
        <header className="dive-head">
          <nav className="dive-revs" aria-label="Revisions">
            {isX && <span className="card-label">{card.title}</span>}
            {!isX && revisions.map((r, i) => (
              <button
                key={r.sha}
                type="button"
                className="rev-pill"
                data-active={i === current || undefined}
                title={r.at ? `${r.label} · ${r.at}` : r.label}
                aria-pressed={i === current}
                onClick={() => setRevIndex(i)}
              >
                {r.label}
              </button>
            ))}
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
          <IconButton icon="copy" label="Copy artifact URL" onClick={() => void navigator.clipboard?.writeText(shareUrl).catch(() => undefined)} />
          <IconButton icon="external" label="Open in new tab" onClick={() => window.open(shareUrl, "_blank", "noopener,noreferrer")} />
          <IconButton icon="close" label="Close (Esc)" onClick={close} />
        </header>
        <div className="dive-stage">
          <div className="dive-artifact">
            {isX ? <XStage card={card} /> : revisions.length > 0 && <Stage card={card} palette={palette} revSha={rev?.sha ?? null} latest={current === latestIndex} />}
            <svg className="dive-ink" data-pen={penOn || undefined} aria-hidden={!penOn} {...pen.handlers}>
              <CommittedDiveStrokes strokes={pen.strokes} />
              <path ref={pen.draftPathRef} />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
});
