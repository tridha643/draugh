import { memo, useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { cardPngUrl } from "../engine/server-sync/cardUrls";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import { writeClipboard } from "../engine/clipboard";
import type { Card } from "../types";
import { Icon, IconButton } from "./icons";
import type { IconName } from "../engine/iconPaths";

interface Popover {
  readonly ref: RefObject<HTMLSpanElement | null>;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly close: () => void;
}

function usePopover(): Popover {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return { ref, open, toggle: () => setOpen((v) => !v), close: () => setOpen(false) };
}

function MenuItem({ icon, onPick, children }: { readonly icon: IconName; readonly onPick: () => void; readonly children: ReactNode }): ReactElement {
  return (
    <button type="button" role="menuitem" className="card-menu__item" onClick={onPick}>
      <Icon name={icon} size={14} />
      <span>{children}</span>
    </button>
  );
}

interface ShareMenuProps {
  readonly card: Card;
  readonly client: DeskClient;
  readonly getShareUrl: () => string;
  readonly urlNoun?: "artifact" | "image";
  readonly png: boolean;
  readonly onNotify: (text: string) => void;
}

export const ShareMenu = memo(function ShareMenu({ card, client, getShareUrl, urlNoun = "artifact", png, onNotify }: ShareMenuProps): ReactElement {
  const { ref, open, toggle, close } = usePopover();
  const copy = (text: string | Promise<string>, what: string): void => {
    close();
    const dive = ref.current?.closest(".dive-panel")?.querySelector(".dive-stage");
    void writeClipboard(text, dive ?? ref.current?.closest(".card")).then((ok) => onNotify(ok ? `Copied ${what}` : `Couldn’t copy ${what}`));
  };
  const openTab = (url: string): void => {
    close();
    window.open(url, "_blank", "noopener,noreferrer");
  };
  return (
    <span ref={ref} className="card-menu" data-open={open || undefined}>
      <IconButton icon="share" label="Share / export" active={open} onClick={toggle} />
      {open && (
        <div className="card-menu__list" role="menu" aria-label="Share and export" onPointerDown={(e) => e.stopPropagation()}>
          {urlNoun === "artifact" && !card.srcdoc && (
            <MenuItem icon="copy" onPick={() => copy(client.cardPermalink(card), "link to latest")}>
              Copy link to latest
            </MenuItem>
          )}
          <MenuItem icon="copy" onPick={() => copy(client.cardMarkdown(card), "as Markdown")}>
            Copy as Markdown
          </MenuItem>
          <MenuItem icon="copy" onPick={() => copy(getShareUrl(), `${urlNoun} URL`)}>
            Copy {urlNoun === "artifact" ? "preview" : urlNoun} URL
          </MenuItem>
          <MenuItem icon="external" onPick={() => openTab(getShareUrl())}>
            Open in new tab
          </MenuItem>
          {png && (
            <>
              <MenuItem icon="image" onPick={() => openTab(cardPngUrl(card))}>
                Open 2× PNG
              </MenuItem>
              <a role="menuitem" className="card-menu__item" href={cardPngUrl(card)} download={`${card.id}-v${card.rev}.png`} rel="noopener noreferrer" onClick={close}>
                <Icon name="download" size={14} />
                <span>Download 2× PNG</span>
              </a>
            </>
          )}
        </div>
      )}
    </span>
  );
});

const WHEN: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };

function revisionWhen(at: string | undefined): string {
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString(undefined, WHEN) : "";
}

interface RevisionMenuProps {
  readonly card: Card;
  readonly client: DeskClient;
  readonly previewSha: string | null;
  readonly onPreview: (revision: Revision | null) => void;
}

export const RevisionMenu = memo(function RevisionMenu({ card, client, previewSha, onPreview }: RevisionMenuProps): ReactElement {
  const { ref, open, toggle, close } = usePopover();
  const [revs, setRevs] = useState<readonly Revision[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void client.cardHistory(card).then((next) => {
      if (alive) setRevs(next);
    });
    return () => {
      alive = false;
    };
  }, [open, client, card.id, card.rev]);

  const latest = revs.at(-1);
  const shown = revs.find((r) => r.sha === previewSha);
  const pick = (rev: Revision): void => {
    close();
    onPreview(rev === latest ? null : rev);
  };
  return (
    <span ref={ref} className="card-menu card-menu--rev" data-open={open || undefined}>
      <button
        type="button"
        className="card-rev card-rev--btn"
        data-preview={previewSha !== null || undefined}
        title={previewSha === null ? "Preview an earlier version" : `Previewing ${shown?.label ?? "an earlier version"} of v${card.rev}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        {shown ? `${shown.label} of v${card.rev}` : `v${card.rev}`}
        <Icon name="tuck" size={10} />
      </button>
      {open && (
        <div className="card-menu__list" role="menu" aria-label="Versions" onPointerDown={(e) => e.stopPropagation()}>
          {revs.toReversed().map((rev) => {
            const active = rev === latest ? previewSha === null : rev.sha === previewSha;
            return (
              <button key={rev.sha} type="button" role="menuitemradio" aria-checked={active} data-active={active || undefined} className="card-menu__item" onClick={() => pick(rev)}>
                <span>{rev.label}</span>
                <span className="card-menu__meta">{rev === latest ? "latest" : revisionWhen(rev.at)}</span>
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
});
