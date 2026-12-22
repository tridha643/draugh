import { useEffect, type Dispatch, type ReactElement, type RefObject, type SetStateAction } from "react";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { CardNeighborhood, OrderedCard } from "../engine/cardOrder";
import type { Card } from "../types";
import { ShareMenu } from "../primitives/CardMenus";
import { CardPickerMenu } from "./CardNavigator";
import type { PenState } from "./DeepDivePen";
import { Icon, IconButton } from "../primitives/icons";
import type { DiveKind } from "./diveKind";

export type DiveViewport = "desktop" | "mobile";

const URL_NOUN = { "x-post": "post", image: "image", frame: "artifact" } as const satisfies Record<DiveKind, string>;

export function useSwitcherDismiss(pickerOpen: boolean, switcherRef: RefObject<HTMLDivElement | null>, setPickerOpen: (open: boolean) => void): void {
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (e: PointerEvent): void => {
      if (switcherRef.current && e.target instanceof Node && !switcherRef.current.contains(e.target)) setPickerOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [pickerOpen]);
}

export function DiveTitle({
  card,
  ordered,
  openMarks,
  nav,
  pickerOpen,
  setPickerOpen,
  switcherRef,
  navigateTo,
}: {
  readonly card: Card;
  readonly ordered: readonly OrderedCard[];
  readonly openMarks: ReadonlyMap<string, number> | undefined;
  readonly nav: CardNeighborhood;
  readonly pickerOpen: boolean;
  readonly setPickerOpen: Dispatch<SetStateAction<boolean>>;
  readonly switcherRef: RefObject<HTMLDivElement | null>;
  readonly navigateTo: (nextId: string) => void;
}): ReactElement {
  if (nav.total <= 1) {
    return (
      <h2 className="dive-title" title={card.title}>
        {card.title}
      </h2>
    );
  }
  return (
    <div ref={switcherRef} className="dive-switcher">
      <IconButton icon="prev" label="Previous card (← or [)" disabled={!nav.prev} onClick={() => nav.prev && navigateTo(nav.prev.card.id)} />
      <button
        type="button"
        className="dive-title-btn"
        title={card.title}
        aria-haspopup="menu"
        aria-expanded={pickerOpen}
        onClick={() => setPickerOpen((v) => !v)}
      >
        <span className="dive-title-btn__text">{card.title}</span>
        <span className="dive-title-btn__count">
          {nav.index + 1}/{nav.total}
        </span>
        <Icon name="tuck" size={14} />
      </button>
      <IconButton icon="next" label="Next card (→ or ])" disabled={!nav.next} onClick={() => nav.next && navigateTo(nav.next.card.id)} />
      {pickerOpen && <CardPickerMenu ordered={ordered} activeId={card.id} openMarks={openMarks} onSelect={(id) => navigateTo(id)} onClose={() => setPickerOpen(false)} />}
    </div>
  );
}

export function DiveTools({
  kind,
  viewport,
  setViewport,
  pen,
  card,
  client,
  shareUrl,
  onNotify,
  onClose,
}: {
  readonly kind: DiveKind;
  readonly viewport: DiveViewport;
  readonly setViewport: (mode: DiveViewport) => void;
  readonly pen: PenState | null;
  readonly card: Card;
  readonly client: DeskClient;
  readonly shareUrl: string;
  readonly onNotify: (text: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <div className="dive-tools">
      {kind === "frame" && (
        <span className="dive-viewport">
          <IconButton icon="desktop" label="Desktop viewport" active={viewport === "desktop"} onClick={() => setViewport("desktop")} />
          <IconButton icon="mobile" label="Mobile viewport" active={viewport === "mobile"} onClick={() => setViewport("mobile")} />
          <span className="dock-rule" aria-hidden="true" />
        </span>
      )}
      {pen && (pen.on || pen.undoable > 0) && <IconButton icon="undo" label="Undo stroke (⌘Z)" disabled={pen.undoable === 0} onClick={pen.onUndo} />}
      {pen && <IconButton icon="redpen" label={pen.on ? "Stop drawing" : "Red pen"} active={pen.on} className="icon-btn--pen" onClick={pen.onToggle} />}
      <ShareMenu card={card} client={client} getShareUrl={() => shareUrl} urlNoun={URL_NOUN[kind]} png={kind === "frame" && !card.srcdoc} onNotify={onNotify} />
      <span data-dive-close="">
        <IconButton icon="close" label="Close (Esc)" onClick={onClose} />
      </span>
    </div>
  );
}
