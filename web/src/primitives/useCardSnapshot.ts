import { useEffect, useLayoutEffect, useState, type ComponentProps } from "react";
import { isSafari } from "../engine/device";
import { cardPngUrl, type SnapshotView } from "../engine/server-sync/cardUrls";
import { markSnapshot } from "./missingSnapshots";
import type { Card } from "../types";

const RETRY_MS = [3_000, 10_000, 30_000, 60_000];
const RESIZE_SETTLE_MS = 300;

export interface CardSnapshots extends SnapshotView {
  readonly zoomedOut: boolean;
  readonly idleScale: SnapshotView["scale"];
}

interface CardUse {
  readonly view: CardSnapshots | undefined;
  readonly hydrated: boolean;
  readonly engaged: boolean;
  readonly scrolls: boolean;
  readonly editing: boolean;
  readonly liveOnly: boolean;
  readonly mainRev: number | undefined;
}

interface PageState {
  readonly forced: boolean;
  readonly available: boolean;
  readonly needsLayer: boolean;
  readonly used: boolean;
}

function replacesLive({ view, hydrated, engaged, editing }: CardUse, { needsLayer, used }: PageState): boolean {
  if (!view) return false;
  if (!hydrated) return true;
  const busy = engaged || editing;
  if (view.zoomedOut) return needsLayer || !busy;
  return needsLayer && !busy && !used;
}

// why: a hidden page would take the wheel and scroll out of sight.
const staysLive = ({ scrolls }: CardUse, { used, forced }: PageState) => used || (scrolls && !forced);

function snapshotMode(use: CardUse, page: PageState) {
  const wanted = !use.liveOnly && replacesLive(use, { ...page, used: staysLive(use, page) });
  const chosen = page.available && !use.liveOnly && page.forced;
  const replacing = page.available && wanted;
  return { chosen, wanted, shown: chosen || replacing, live: !replacing && (use.hydrated || use.liveOnly) };
}

// why: with the picture already loaded, changing between it and the live page never leaves the Card blank.
const standsBy = ({ view, liveOnly }: CardUse, drawable: boolean) => drawable && !liveOnly && view !== undefined;

function pictureView(use: CardUse, wanted: boolean, size: string, attempt: number) {
  if (!use.view) return undefined;
  const { palette, scale, idleScale } = use.view;
  return { palette, scale: wanted && use.hydrated ? scale : idleScale, size, attempt };
}

function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(setSettled, delay, value);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

function useSnapshotRetry(card: Card, version: string, wanted: boolean) {
  const [failures, setFailures] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const missing = wanted && (failed || card.srcdoc !== undefined);

  // why: a passive effect can clear the first image error before its live fallback mounts.
  useLayoutEffect(() => {
    setFailed(false);
    setFailures(0);
  }, [version]);
  useEffect(() => {
    const delay = RETRY_MS[failures - 1];
    if (delay === undefined) return;
    const timer = setTimeout(setAttempt, delay, failures);
    return () => clearTimeout(timer);
  }, [failures]);
  useEffect(() => {
    markSnapshot(card.id, missing);
    return () => markSnapshot(card.id, false);
  }, [card.id, missing]);

  return { failed, missing, setFailed, setFailures, attempt };
}

export function useCardSnapshot(card: Card, use: CardUse) {
  const { view, engaged, mainRev } = use;
  const version = `${card.rev}/${mainRev}`;
  const [forced, setForced] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [used, setUsed] = useState(false);
  const [layeredVersion, setLayeredVersion] = useState<string | null>(null);
  const size = useSettled(`${Math.round(card.frame.w)}x${Math.round(card.frame.h)}`, RESIZE_SETTLE_MS);
  const { failed, missing, setFailed, setFailures, attempt } = useSnapshotRetry(card, version, view !== undefined);
  const drawable = !card.srcdoc;
  const available = drawable && !failed;
  const { chosen, wanted, shown, live } = snapshotMode(use, { forced, available, needsLayer: layeredVersion === version, used });

  useEffect(() => {
    if (!live) setLiveLoaded(false);
    setUsed((before) => live && (before || engaged));
  }, [live, engaged]);
  useEffect(() => {
    setLoaded(false);
  }, [version, forced]);

  const image: ComponentProps<"img"> = {
    src: cardPngUrl(card, chosen ? undefined : pictureView(use, wanted, size, attempt), mainRev),
    alt: `${card.title} snapshot`,
    draggable: false,
    loading: "lazy",
    style: { visibility: shown || (available && !liveLoaded) ? "visible" : "hidden" },
    onLoad: () => {
      setLoaded(true);
      setFailed(false);
    },
    onError: () => {
      setFailed(true);
      setFailures((count) => count + 1);
    },
  };

  return {
    available, chosen, shown, live,
    image: shown || standsBy(use, drawable) ? image : null,
    unavailable: missing && !live,
    hidesLive: shown && loaded,
    toggle: () => setForced((on) => !on),
    onLiveLoaded: () => setLiveLoaded(true),
    onLayers: (needed: boolean) => setLayeredVersion(needed && isSafari() ? version : null),
  };
}
