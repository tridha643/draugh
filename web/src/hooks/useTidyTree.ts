import { useCallback, useEffect, useRef } from "react";
import { prefersReducedMotion } from "../components/motion";
import { criticallyDampedGlide, GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { queryCardEl } from "./canvasElements";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

const TIDY_SPRING_MS = 420;

export function useTidyTree(options: UseBoardChromeOptions): React.RefObject<() => void> {
  const { stateRef, worldRef, camera, showToast } = options;

  const tidyAnimRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
    },
    [],
  );

  const tidyTree = useCallback(() => {
    void import("../engine/treeLayout").then(({ computeTreeLayout }) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      if (present.cards.length < 2) return;
      const layoutTargets = computeTreeLayout(present.cards, present.edges);
      const movedCards = present.cards.filter((card) => {
        const next = layoutTargets.get(card.id);
        return (
          next !== undefined &&
          (Math.abs(next.x - card.frame.x) > 1 || Math.abs(next.y - card.frame.y) > 1)
        );
      });
      if (movedCards.length === 0) {
        showToast("Tree already tidy");
        return;
      }
      const finish = (): void => {
        tidyAnimRef.current = null;
        const latest = boardState.present();
        const nextCards = latest.cards.map((card) => {
          const target = layoutTargets.get(card.id);
          return target ? { ...card, frame: { ...card.frame, x: target.x, y: target.y } } : card;
        });
        boardState.commitBoard({ ...latest, cards: nextCards });
        const bounds = unionBoundsOrNull(nextCards.map((card) => card.frame));
        if (bounds) camera.glideToBounds(bounds, 80, GLIDE_OMEGA_AUTO);
        showToast("Tidied into tree");
      };
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
      if (prefersReducedMotion()) {
        finish();
        return;
      }
      const entries = movedCards.flatMap((card) => {
        const element = queryCardEl(worldRef.current, card.id);
        const targetFrame = layoutTargets.get(card.id);
        return element && targetFrame
          ? [{ element, fromX: card.frame.x, fromY: card.frame.y, toX: targetFrame.x, toY: targetFrame.y }]
          : [];
      });
      const startedAt = performance.now();
      const tick = (now: number): void => {
        const progress = Math.min(1, (now - startedAt) / TIDY_SPRING_MS);
        const eased = criticallyDampedGlide(progress);
        for (const entry of entries) {
          const x = entry.fromX + (entry.toX - entry.fromX) * eased;
          const y = entry.fromY + (entry.toY - entry.fromY) * eased;
          entry.element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        if (progress >= 1) {
          finish();
          return;
        }
        tidyAnimRef.current = requestAnimationFrame(tick);
      };
      tidyAnimRef.current = requestAnimationFrame(tick);
    });
  }, [camera, showToast, stateRef, worldRef]);
  const tidyTreeRef = useRef(tidyTree);
  tidyTreeRef.current = tidyTree;

  return tidyTreeRef;
}
