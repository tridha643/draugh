import { useEffect, useMemo, useState } from "react";
import { hydratesOnSight } from "../hooks/cardHydration";
import type { CanvasStageProps } from "./canvasStageProps";

const loadArtifact = () => import("../primitives/ArtifactCard");
const loadInk = () => import("../primitives/InkLayer");
const loadDraft = () => import("../primitives/ActiveInkOverlay");

// why: Suspense can delay the first stroke even after the renderer has loaded.
function useRenderer<T>(load: () => Promise<T>, needed: boolean) {
  const [renderer, setRenderer] = useState<T>();
  useEffect(() => {
    if (!needed || renderer) return;
    void load().then(
      (mod) => setRenderer(() => mod),
      (error) => setRenderer(() => { throw error; }),
    );
  }, [load, needed, renderer]);
  return renderer;
}

type RendererState = Pick<CanvasStageProps["state"], "board" | "readonly" | "loaded">;

export function useCanvasRenderers({ board, readonly: readonlyBoard, loaded }: RendererState, tool: CanvasStageProps["tool"]) {
  const draft = useRenderer(loadDraft, !readonlyBoard);
  const hasInk = board.ink.length + board.marks.length + (board.primitives?.length ?? 0) > 0;
  const ink = useRenderer(loadInk, hasInk || (tool !== "select" && tool !== "hand"));
  const hasArtifacts = useMemo(() => board.cards.some(hydratesOnSight), [board.cards]);
  const artifact = useRenderer(loadArtifact, hasArtifacts);
  const loading = (hasInk && !ink) || (hasArtifacts && !artifact);
  return { artifact, ink, draft, loading: useInitialLoad(loaded, loading) };
}

// why: making an interactive canvas inert again steals focus from the first note.
function useInitialLoad(loaded: boolean, waiting: boolean) {
  const [ready, setReady] = useState(false);
  if (!ready && loaded && !waiting) setReady(true);
  return !ready && waiting;
}
