import { useEffect, useState, type ComponentProps } from "react";
import { cardPngUrl, type SnapshotView } from "../engine/server-sync/cardUrls";
import type { Card } from "../types";

interface SnapshotOptions {
  readonly view: SnapshotView | undefined;
  readonly replacesLive: boolean;
  readonly allowed: boolean;
  readonly hydrated: boolean;
}

interface SnapshotMode {
  readonly chosen: boolean;
  readonly shown: boolean;
  readonly live: boolean;
  readonly mounted: boolean;
}

function snapshotMode(usable: boolean, forced: boolean, { view, replacesLive, hydrated }: SnapshotOptions): SnapshotMode {
  const replacing = usable && replacesLive;
  const shown = replacing || (usable && forced);
  const live = hydrated && !replacing;
  // why: with the picture already loaded, changing between it and the live page never leaves the Card blank.
  const standsBy = usable && live && view !== undefined;
  return { chosen: usable && forced, shown, live, mounted: shown || standsBy };
}

export function useCardSnapshot(card: Card, options: SnapshotOptions) {
  const [forced, setForced] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const available = !card.srcdoc && !failed;
  const { chosen, shown, live, mounted } = snapshotMode(available && options.allowed, forced, options);

  useEffect(() => {
    if (!live) setLiveLoaded(false);
  }, [live]);
  useEffect(() => {
    setLoaded(false);
  }, [card.rev, forced]);
  useEffect(() => {
    setFailed(false);
  }, [card.rev, options.view]);

  const image: ComponentProps<"img"> = {
    src: cardPngUrl(card, chosen ? undefined : options.view),
    alt: `${card.title} snapshot`,
    draggable: false,
    loading: "lazy",
    style: { visibility: shown || !liveLoaded ? "visible" : "hidden" },
    onLoad: () => setLoaded(true),
    onError: () => setFailed(true),
  };

  return {
    available, chosen, shown, live,
    image: mounted ? image : null,
    hidesLive: shown && loaded,
    toggle: () => setForced((on) => !on),
    onLiveLoaded: () => setLiveLoaded(true),
  };
}
