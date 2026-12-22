import { useCallback, useEffect, useState } from "react";
import type { CardProps, PropValues } from "../../../src/domain/card-props";
import type { PageProps } from "../engine/bridge";
import { shownView } from "../engine/propView";
import type { Card } from "../types";
import { liveFrames, propsDrafts, shownInstances } from "./liveCardFrames";

export function useShownProps(card: Card, mainRev: number | undefined, previewing: boolean) {
  const [manifest, setManifest] = useState<{ rev: number; declaration: string; spec: CardProps } | null>(null);
  // why: an instance keeps its own revision when its source changes, so the source revision inside the declaration must match too.
  const current = manifest?.rev === card.rev && manifest.spec.component?.rev === mainRev;
  const props = current && !previewing ? manifest : null;

  useEffect(() => {
    if (!props?.spec.component) return;
    shownInstances.set(card.id, shownView(props.rev, props.spec, undefined));
    return () => void shownInstances.delete(card.id);
  }, [card.id, props]);

  const onProps = ({ declaration, spec, rev }: PageProps): void => {
    // why: a page that is being replaced can still answer after the Card's revision has moved on.
    const isOldPage = rev !== undefined && rev !== String(card.rev);
    if (isOldPage || previewing || card.kind !== "html") return;
    setManifest({ rev: card.rev, declaration, spec });
  };

  const previewProps = useCallback((values: PropValues) => {
    if (!props) return;
    const { rev, declaration, spec } = props;
    if (spec.controls.some(c => values[c.key] !== spec.values[c.key])) propsDrafts.set(card.id, { rev, declaration, values, component: spec.component });
    else propsDrafts.delete(card.id);
    liveFrames.get(card.id)?.contentWindow?.postMessage({ type: "desk:props", declaration, values }, "*");
  }, [card.id, props]);

  return { props, onProps, previewProps };
}
