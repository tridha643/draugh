/**
 * Gesture transactions: every inline style or attribute a drag writes on the DOM fast path goes through a journal
 * that remembers the value it replaced, so a gesture ends by rewinding the DOM to exactly what React rendered. On
 * pointerup the commit render then writes the new positions; on Escape or `pointercancel` nothing commits and the
 * rewind alone restores the pre-gesture picture.
 */

type Styled = Element & ElementCSSInlineStyle;

export interface DomJournal {
  /** Set one inline style property (kebab-case, e.g. `transform`, `z-index`), remembering its pre-gesture value. */
  style(el: Styled, prop: string, value: string): void;
  /** Set one attribute, remembering its pre-gesture value (absent stays absent on rewind). */
  attr(el: Element, name: string, value: string): void;
  /** Put every touched style and attribute back to its pre-gesture value and forget them. */
  rewind(): void;
  /** Number of distinct style properties and attributes written since the last rewind. */
  readonly size: number;
}

export function createDomJournal(): DomJournal {
  const styles = new Map<Styled, Map<string, string>>();
  const attrs = new Map<Element, Map<string, string | null>>();
  let size = 0;
  return {
    style(el, prop, value) {
      let saved = styles.get(el);
      if (!saved) styles.set(el, (saved = new Map()));
      if (!saved.has(prop)) {
        saved.set(prop, el.style.getPropertyValue(prop));
        size++;
      }
      el.style.setProperty(prop, value);
    },
    attr(el, name, value) {
      let saved = attrs.get(el);
      if (!saved) attrs.set(el, (saved = new Map()));
      if (!saved.has(name)) {
        saved.set(name, el.getAttribute(name));
        size++;
      }
      el.setAttribute(name, value);
    },
    rewind() {
      for (const [el, saved] of styles) {
        for (const [prop, value] of saved) {
          if (value === "") el.style.removeProperty(prop);
          else el.style.setProperty(prop, value);
        }
      }
      for (const [el, saved] of attrs) {
        for (const [name, value] of saved) {
          if (value === null) el.removeAttribute(name);
          else el.setAttribute(name, value);
        }
      }
      styles.clear();
      attrs.clear();
      size = 0;
    },
    get size() {
      return size;
    },
  };
}

/**
 * Ink elements a drag should translate on their own: drops any that sit inside an already-translated group
 * (a carried card's anchored-ink group), which would otherwise move twice as far as the pointer.
 */
export function withoutCarried<E extends Element>(els: readonly E[], groups: readonly Element[]): E[] {
  if (groups.length === 0) return els.slice();
  return els.filter((el) => !groups.some((g) => g !== el && g.contains(el)));
}

// ── cancel ──────────────────────────────────────────────────────────────────

export type GestureKind =
  | "pan"
  | "pinch"
  | "move"
  | "rig"
  | "marquee"
  | "draw"
  | "erase"
  | "frame-draw"
  | "frame-move"
  | "lasso"
  | "laser"
  | "edge-bend"
  | "note-move"
  | "note-resize";

/** What Escape / `pointercancel` may do to unwind a gesture. Nothing here commits to the board or its undo history. */
export interface GestureRevert {
  readonly journal: DomJournal;
  /** Pan / pinch: stop the camera where it is (a view change is not an edit) without fling momentum. */
  readonly settleCamera: () => void;
  /** Drop the board draft preview (rig, edge bend, eraser, bound arrows following a drag). */
  readonly clearDraft: () => void;
  /** Drop the live in-progress stroke or shape. */
  readonly clearInkDraft: () => void;
  /** Hide the marquee, lasso, frame preview, snap guides and magnetic snap ports. */
  readonly clearOverlays: () => void;
  /** Rigging box back at rest: no active handle, no readout, no carried drag offset. */
  readonly endRig: () => void;
  /** Put back the selection the gesture replaced at pointerdown (marquee). */
  readonly restoreSelection: () => void;
}

type RevertStep = Exclude<keyof GestureRevert, "journal" | "clearOverlays">;

/** Per gesture kind, the steps that undo its live preview. The DOM journal and overlays are always rewound. */
export const CANCEL_STEPS: Readonly<Record<GestureKind, readonly RevertStep[]>> = {
  pan: ["settleCamera"],
  pinch: ["settleCamera"],
  move: ["endRig", "clearDraft"],
  "frame-move": ["clearDraft"],
  rig: ["endRig", "clearDraft"],
  "edge-bend": ["clearDraft"],
  marquee: ["restoreSelection"],
  draw: ["clearInkDraft"],
  erase: ["clearDraft"],
  "frame-draw": [],
  lasso: [],
  laser: [],
  "note-move": [],
  "note-resize": [],
};

/** Abort a gesture: rewind every DOM write, clear overlays, then undo the kind's own preview. */
export function cancelGesture(kind: GestureKind, fx: GestureRevert): void {
  fx.journal.rewind();
  fx.clearOverlays();
  for (const step of CANCEL_STEPS[kind]) fx[step]();
}

/** Track a fixed screen-space rest point so small samples can't accumulate into a slow drag. */
export interface PenRest {
  readonly x: number;
  readonly y: number;
  readonly samples: number;
}

export function penRest(previous: PenRest | null, tip: { x: number; y: number }, samples: number): PenRest | null {
  if (samples < 8) return null;
  if (previous && Math.hypot(tip.x - previous.x, tip.y - previous.y) <= 3) return previous;
  return { x: tip.x, y: tip.y, samples };
}
