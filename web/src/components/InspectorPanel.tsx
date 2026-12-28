import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import type { Palette } from "../../../src/domain/board-values";
import type { PickedElement } from "../engine/bridge";
import { writeClipboard } from "../engine/clipboard";
import { distanceRows, edgesWithin, elementName, inspectionHandoff, measurementText, roundPx, styleGroups, type RowGroup } from "../engine/inspection";
import { staleReason, type Inspection } from "../engine/staleInspection";
import { boundsIntersect } from "../engine/planeGeometry";
import { queryCardEl } from "../hooks/canvasElements";
import type { InspectorController } from "../hooks/useInspector";
import { Icon } from "../primitives/icons";
import type { Card } from "../types";

interface InspectorPanelProps {
  readonly inspection: Inspection;
  readonly card: Card;
  readonly mainRev: number | undefined;
  readonly board: string;
  readonly palette: Palette;
  readonly readonly: boolean;
  readonly measuring: boolean;
  readonly inspector: InspectorController;
  readonly onNotify: (text: string) => void;
}

function coversPicked(panel: HTMLElement, { cardId, picked: { rect } }: Inspection): boolean {
  const frame = queryCardEl(panel.parentElement, cardId)?.querySelector("iframe");
  if (!frame) return false;
  const page = frame.getBoundingClientRect();
  const { x, y, width: w, height: h } = panel.getBoundingClientRect();
  const scale = page.width / frame.offsetWidth;
  return boundsIntersect({ x: page.x + rect.x * scale, y: page.y + rect.y * scale, w: rect.w * scale, h: rect.h * scale }, { x, y, w, h });
}

type Copy = (text: string, done: string) => void;

function SpaceDiagram({ rect, page }: PickedElement): ReactElement {
  const edges = page && edgesWithin(rect, page);
  const size = `${roundPx(rect.w)} × ${roundPx(rect.h)}`;
  return (
    <figure className="inspector__space">
      <figcaption>{edges ? "Size and space to Card edges, in px" : "Size, in px"}</figcaption>
      <div>
        {edges && (["top", "left", "right", "bottom"] as const).map((side) => (
          <span key={side} data-side={side} aria-label={`${side} ${roundPx(edges[side])}`}>{roundPx(edges[side])}</span>
        ))}
        <strong aria-label={`Size ${size}`}>{size}</strong>
      </div>
    </figure>
  );
}

function Rows({ title, rows, onCopy }: RowGroup & { readonly onCopy: Copy }): ReactElement {
  return (
    <section>
      <h3>{title}</h3>
      {rows.map(({ label, value, swatch }) => (
        <button key={label} type="button" className="inspector__row" title={`Copy ${value}`} onClick={() => onCopy(value, `Copied ${label.toLowerCase()}`)}>
          <span>{label}</span>
          <span className="inspector__value">
            {swatch && <i style={{ backgroundColor: swatch }} />}
            {value}
          </span>
        </button>
      ))}
    </section>
  );
}

export function InspectorPanel({ inspection, card, mainRev, board, palette, readonly, measuring, inspector, onNotify }: InspectorPanelProps): ReactElement {
  const { cardId, picked, measured } = inspection;
  const { element } = picked;
  const { onClose } = inspector;
  const rootRef = useRef<HTMLElement>(null);
  const stale = staleReason(inspection, card, mainRev, palette);
  const [isAside, setAside] = useState(false);
  useLayoutEffect(() => setAside(coversPicked(rootRef.current!, inspection)), [picked]);

  // why: the click that picked left the keyboard inside the Card, where Escape can't close this panel.
  useEffect(() => rootRef.current?.focus({ preventScroll: true }), [inspection]);
  // why: old numbers remove or disable the button in use, and the keyboard would fall back to the Card selected behind the panel.
  useEffect(() => {
    const focused = document.activeElement;
    if (stale && (focused === document.body || rootRef.current?.contains(focused))) rootRef.current?.focus({ preventScroll: true });
  }, [stale]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !measuring) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [measuring, onClose]);

  const copy: Copy = (text, done) => {
    void writeClipboard(text, rootRef.current).then((ok) => onNotify(ok ? done : "Couldn’t copy to clipboard"));
  };
  // why: the panel takes the keyboard, so Delete or an arrow key here must not reach the Card selected behind it.
  const keepPlainKeys = (event: ReactKeyboardEvent): void => {
    if (event.key !== "Escape" && !event.metaKey && !event.ctrlKey) event.stopPropagation();
  };

  return (
    <aside ref={rootRef} className="inspector" aria-label="Element inspector" data-measuring={measuring || undefined} data-aside={isAside || undefined} tabIndex={-1} onKeyDown={keepPlainKeys}>
      <header>
        <h2 title={element.selector}>{elementName(element)}</h2>
        {!readonly && <button type="button" className="gen-btn gen-btn--primary" disabled={stale !== null} onClick={inspector.onAddNote}>Comment</button>}
        <button type="button" className="inspector__close" aria-label="Close inspector" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
        {element.textSnippet && <p>{element.textSnippet}</p>}
      </header>
      {stale && (
        <div className="inspector__stale" role="status">
          <span>{stale}</span>
          <button type="button" className="gen-btn" onClick={() => inspector.onInspect(cardId)}>Pick again</button>
        </div>
      )}
      <div className="inspector__body">
        <SpaceDiagram {...picked} />
        {measured && <Rows title={`Distance to ${elementName(measured.element)}`} rows={distanceRows(measured.from, measured.rect)} onCopy={copy} />}
        {!stale && (
          <button type="button" className="gen-btn" aria-pressed={measuring} onClick={() => (measuring ? inspector.onInspect(null) : inspector.onMeasure())}>
            {measuring ? "Click another element…" : "Measure to another element"}
          </button>
        )}
        {styleGroups(picked).map((group) => <Rows key={group.title} {...group} onCopy={copy} />)}
      </div>
      <footer>
        <button type="button" className="gen-btn" onClick={() => copy(measurementText(inspection), "Copied measurements")}>Copy</button>
        <button type="button" className="gen-btn" onClick={() => copy(inspectionHandoff(inspection, card, board, stale), "Copied. Paste it to your agent")}>Copy for agent</button>
      </footer>
    </aside>
  );
}
