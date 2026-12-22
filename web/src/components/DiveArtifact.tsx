import type { ReactElement, RefObject } from "react";
import type { Card, ImageContent } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { useXPost } from "../primitives/useXPost";
import { XReader } from "../primitives/XReader";
import { PenSurface, type PenState } from "./DeepDivePen";
import { CompareLayers, type CompareSplit, type RevisionView } from "./DeepDiveRevisions";
import { type AnchoredInk, AnchoredInkLayers } from "./DiveAnchoredInk";
import { DiveFrameStage } from "./DiveFrameStage";
import { type DiveImageLayout, DiveImageStage } from "./DiveImageStage";
import type { DiveKind } from "./diveKind";

function DivePostStage({ card }: { readonly card: Card }): ReactElement {
  const post = useXPost(card);
  return <div className="dive-x">{post ? <XReader post={post} full /> : <p className="x-pending">{post === null ? "Couldn’t load this post." : `Loading ${card.title}…`}</p>}</div>;
}

export function DiveArtifact({
  artifactRef,
  kind,
  card,
  palette,
  image,
  imgRef,
  onImageLayout,
  view,
  split,
  ink,
  imageLayout,
  stage,
  pen,
}: {
  readonly artifactRef: RefObject<HTMLDivElement | null>;
  readonly kind: DiveKind;
  readonly card: Card;
  readonly palette: Palette;
  readonly image: ImageContent | undefined;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly onImageLayout: () => void;
  readonly view: RevisionView;
  readonly split: CompareSplit;
  readonly ink: AnchoredInk;
  readonly imageLayout: DiveImageLayout | null;
  readonly stage: Pick<Parameters<typeof DiveFrameStage>[0], "mainRev" | "onOwnAnchorLayout" | "onBorrowedChange" | "onPrompt" | "resolverRef">;
  readonly pen: PenState | null;
}): ReactElement {
  const { compare } = view;
  return (
    <div ref={artifactRef} className="dive-artifact" data-compare={compare !== null || undefined} data-kind={kind}>
      {kind === "x-post" && <DivePostStage card={card} />}
      {kind === "image" && <DiveImageStage card={card} image={image} imgRef={imgRef} onLayout={onImageLayout} />}
      {kind === "frame" && (
        <DiveFrameStage
          key={compare ? "compare-" + compare.baseline.sha : "single"}
          card={card}
          palette={palette}
          revSha={view.rev?.sha ?? null}
          latest={view.stageLatest}
          watchedAnchors={ink.watchedAnchors}
          {...stage}
        />
      )}
      {compare && <CompareLayers key={stage.mainRev} card={card} palette={palette} baseline={compare.baseline} split={split} />}
      <AnchoredInkLayers ink={ink} imageLayout={imageLayout} />
      <PenSurface pen={pen} />
    </div>
  );
}
