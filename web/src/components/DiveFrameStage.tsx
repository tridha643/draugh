import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactElement, type RefObject } from "react";
import { isTrustedBridgeEvent } from "../engine/frameTrust";
import { parseBridgeMessage, runBridgeMessage, type ResolvedAnchor } from "../engine/bridge";
import { cardSandboxOrigin, sandboxUrl } from "../engine/server-sync/cardUrls";
import { withPalette } from "../engine/srcdocPalette";
import type { WatchedAnchor } from "../engine/sectionAnchor";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import type { Card } from "../types";
import type { Point } from "../../../src/domain/geo";
import type { Palette } from "../../../src/domain/board-values";
import { borrowLiveFrame, canBorrowLiveFrame, restorePropsPreview } from "../primitives/liveCardFrames";

const ANCHOR_TIMEOUT_MS = 400;

export type AnchorResolver = (point: Point) => Promise<ResolvedAnchor | null>;

type PendingAnchors = Map<string, (res: ResolvedAnchor | null) => void>;

function useOwnAnchorResolver(ownRef: RefObject<HTMLIFrameElement | null>, resolverRef: MutableRefObject<AnchorResolver | null>): RefObject<PendingAnchors> {
  const pendingAnchorsRef = useRef<PendingAnchors>(new Map());

  useEffect(() => {
    const pending = pendingAnchorsRef.current;
    let nextRequest = 1;
    resolverRef.current = (point) => {
      const win = ownRef.current?.contentWindow;
      if (!win) return Promise.resolve(null);
      const requestId = `dive-anc-${nextRequest++}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          resolve(null);
        }, ANCHOR_TIMEOUT_MS);
        pending.set(requestId, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
        win.postMessage({ type: "desk:resolve-anchor", requestId, x: point.x, y: point.y }, "*");
      });
    };
    return () => {
      resolverRef.current = null;
    };
  }, [resolverRef]);

  return pendingAnchorsRef;
}

function useBorrowedFrame(cardId: string, latest: boolean, onBorrowedChange: (borrowed: boolean) => void) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageKey = `${cardId}:${latest ? "live" : "rev"}`;
  const [outcome, setOutcome] = useState<{ readonly key: string; readonly borrowed: boolean } | null>(null);

  const borrowed = latest && (outcome?.key === stageKey ? outcome.borrowed : canBorrowLiveFrame(cardId));

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!latest || !host) {
      setOutcome({ key: stageKey, borrowed: false });
      onBorrowedChange(false);
      return;
    }
    const restore = borrowLiveFrame(cardId, host);
    const isBorrowed = restore !== null;
    setOutcome({ key: stageKey, borrowed: isBorrowed });
    onBorrowedChange(isBorrowed);
    return () => {
      restore?.();
      onBorrowedChange(false);
    };
  }, [cardId, latest, stageKey, onBorrowedChange]);

  return { hostRef, borrowed };
}

function useOwnFrameMessages({
  card,
  ownRef,
  pendingAnchorsRef,
  onOwnAnchorLayout,
  onPrompt,
}: {
  readonly card: Card;
  readonly ownRef: RefObject<HTMLIFrameElement | null>;
  readonly pendingAnchorsRef: RefObject<PendingAnchors>;
  readonly onOwnAnchorLayout: (layout: CardAnchorLayout) => void;
  readonly onPrompt: (text: string) => void;
}): void {
  const ownRectsRef = useRef<CardAnchorLayout["rects"]>({});
  const onOwnAnchorLayoutRef = useRef(onOwnAnchorLayout);
  onOwnAnchorLayoutRef.current = onOwnAnchorLayout;
  const onPromptRef = useRef(onPrompt);
  onPromptRef.current = onPrompt;
  const expectedOriginRef = useRef(cardSandboxOrigin(card));
  expectedOriginRef.current = cardSandboxOrigin(card);

  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const fromOwn = isTrustedBridgeEvent(e, ownRef.current, expectedOriginRef.current);
      const msg = fromOwn ? parseBridgeMessage(e.data) : null;
      if (!msg) return;
      if (msg.kind === "anchor-rects") {
        ownRectsRef.current = msg.rects;
        onOwnAnchorLayoutRef.current({ scrollTop: msg.scrollTop, rects: msg.rects });
      } else if (msg.kind === "scroll-state") {
        onOwnAnchorLayoutRef.current({ scrollTop: msg.top, rects: ownRectsRef.current });
      } else if (msg.kind === "anchor-resolved") {
        const done = pendingAnchorsRef.current.get(msg.requestId);
        pendingAnchorsRef.current.delete(msg.requestId);
        done?.(msg);
      } else if (msg.kind === "prompt") {
        onPromptRef.current(msg.text);
      } else {
        runBridgeMessage(msg, ownRef.current, () => undefined);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}

export function DiveFrameStage({
  card,
  mainRev,
  palette,
  revSha,
  latest,
  watchedAnchors,
  onOwnAnchorLayout,
  onBorrowedChange,
  onPrompt,
  resolverRef,
}: {
  card: Card;
  mainRev: number | undefined;
  palette: Palette;
  revSha: string | null;
  latest: boolean;
  watchedAnchors: readonly WatchedAnchor[];
  onOwnAnchorLayout: (layout: CardAnchorLayout) => void;
  onBorrowedChange: (borrowed: boolean) => void;
  onPrompt: (text: string) => void;
  resolverRef: MutableRefObject<AnchorResolver | null>;
}): ReactElement {
  const ownRef = useRef<HTMLIFrameElement>(null);
  const watchedRef = useRef(watchedAnchors);
  watchedRef.current = watchedAnchors;
  const pendingAnchorsRef = useOwnAnchorResolver(ownRef, resolverRef);
  const { hostRef, borrowed } = useBorrowedFrame(card.id, latest, onBorrowedChange);

  useEffect(() => {
    if (borrowed) return;
    ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedAnchors }, "*");
  }, [borrowed, watchedAnchors]);

  useOwnFrameMessages({ card, ownRef, pendingAnchorsRef, onOwnAnchorLayout, onPrompt });

  const showOwn = !borrowed;
  const srcdoc = card.srcdoc ? withPalette(card.srcdoc, palette) : undefined;
  return (
    <div ref={hostRef} className="dive-frame-host">
      {showOwn && (
        <iframe
          key={`${card.id}:${latest ? "live" : (revSha ?? "live")}:${mainRev}`}
          ref={ownRef}
          className="artifact-frame artifact-frame--live"
          title={card.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={srcdoc ? undefined : sandboxUrl(card, palette, latest ? undefined : (revSha ?? undefined))}
          srcDoc={srcdoc}
          onLoad={() => {
            if (latest) restorePropsPreview(card, ownRef.current);
            if (watchedRef.current.length > 0) {
              ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedRef.current }, "*");
            }
          }}
        />
      )}
    </div>
  );
}
