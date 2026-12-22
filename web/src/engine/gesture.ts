type Styled = Element & ElementCSSInlineStyle;

export interface DomJournal {
  style(el: Styled, prop: string, value: string): void;
  attr(el: Element, name: string, value: string): void;
  rewind(): void;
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

export function withoutCarried<E extends Element>(els: readonly E[], groups: readonly Element[]): E[] {
  if (groups.length === 0) return els.slice();
  return els.filter((el) => !groups.some((g) => g !== el && g.contains(el)));
}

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

export interface GestureRevert {
  readonly journal: DomJournal;
  readonly settleCamera: () => void;
  readonly clearDraft: () => void;
  readonly clearInkDraft: () => void;
  readonly clearOverlays: () => void;
  readonly endRig: () => void;
  readonly restoreSelection: () => void;
}

type RevertStep = Exclude<keyof GestureRevert, "journal" | "clearOverlays">;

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

export function cancelGesture(kind: GestureKind, fx: GestureRevert): void {
  fx.journal.rewind();
  fx.clearOverlays();
  for (const step of CANCEL_STEPS[kind]) fx[step]();
}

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
