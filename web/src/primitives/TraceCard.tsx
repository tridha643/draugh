import { memo, useCallback, useEffect, useRef, useState, type PointerEvent, type ReactElement } from "react";
import { cardRawUrl } from "../engine/server-sync/deskClient";
import { apiBase } from "../host";
import { isAutoHeight } from "../engine/sizing";
import { formatDuration, parseTraceContent, tallyLabel, tallyTrace, traceFile, type TraceContent, type TraceStep } from "../engine/trace";
import type { Card } from "../types";
import { Icon, IconButton } from "../components/icons";

const assetHref = (url: string): string => (url.startsWith("/") ? `${apiBase()}${url}` : url);

/** The card's trace from `GET /v1/cards/:id?raw=1`; with no inline steps, an uploaded `/a/` trace file fills them in. */
function useTraceContent(card: Card): TraceContent | null | undefined {
  const url = cardRawUrl(card);
  const key = `${url}:${card.rev}`;
  const [loaded, setLoaded] = useState<{ key: string; trace: TraceContent | null }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async (): Promise<TraceContent | null> => {
      const res = await fetch(url, { signal });
      const detail = res.ok ? await res.json() : null;
      if (signal.aborted || typeof detail?.content !== "string") return null;
      const parsed = parseTraceContent(detail.content);
      if (parsed.steps.length > 0 || !parsed.assetUrl?.startsWith("/a/")) return parsed;
      setLoaded({ key, trace: parsed });
      const file = await fetch(assetHref(parsed.assetUrl), { signal }).catch(() => null);
      if (!file?.ok) return parsed;
      return { ...parsed, steps: parseTraceContent(await file.text()).steps };
    };
    void load().catch(() => null).then((trace) => {
      if (!signal.aborted) setLoaded({ key, trace });
    });
    return () => controller.abort();
  }, [key, url]);
  return loaded?.key === key ? loaded.trace : undefined;
}

const KIND_LABELS: Readonly<Record<TraceStep["kind"], string>> = { prompt: "Prompt", message: "Reply", reasoning: "Thinking", tool: "Tool" };
const STATUS_LABELS: Readonly<Record<NonNullable<TraceStep["status"]>, string>> = { ok: "Succeeded", error: "Failed", running: "Running" };

const stop = (e: PointerEvent): void => e.stopPropagation();

interface TraceStepRowProps {
  readonly index: number;
  readonly step: TraceStep;
  readonly open: boolean;
  /** Rows take clicks only when true, so a first press on an unselected card still selects and drags it. */
  readonly interactive: boolean;
  readonly onToggle: (index: number) => void;
  /** Present when the step's card is on the board: the row gains a link that jumps to it. */
  readonly onFocusCard?: (cardId: string) => void;
}

/** One trace step: status dot, kind, one-line title, duration, and an expandable detail. */
export const TraceStepRow = memo(function TraceStepRow({ index, step, open, interactive, onToggle, onFocusCard }: TraceStepRowProps): ReactElement {
  const cells = (
    <>
      <span className="trace-step__dot" role="img" aria-label={step.status ? STATUS_LABELS[step.status] : "No status"} />
      <span className="trace-step__kind">{KIND_LABELS[step.kind]}</span>
      <span className="trace-step__title">{step.title}</span>
      {step.durationMs !== undefined && <span className="trace-step__time">{formatDuration(step.durationMs)}</span>}
    </>
  );
  const cardId = step.cardId;
  return (
    <li className="trace-step" data-kind={step.kind} data-status={step.status} data-open={open || undefined}>
      {step.detail === undefined ? (
        <div className="trace-step__row">{cells}</div>
      ) : (
        <button
          type="button"
          className="trace-step__row"
          aria-expanded={open}
          tabIndex={interactive ? 0 : -1}
          onPointerDown={interactive ? stop : undefined}
          onClick={interactive ? () => onToggle(index) : undefined}
        >
          {cells}
          <Icon name={open ? "untuck" : "tuck"} size={12} />
        </button>
      )}
      {cardId !== undefined && onFocusCard && (
        <button type="button" className="trace-step__card" title={`Go to card ${cardId}`} onPointerDown={stop} onClick={() => onFocusCard(cardId)}>
          {cardId}
        </button>
      )}
      {open && step.detail !== undefined && (
        <pre className="trace-step__detail" onPointerDown={interactive ? stop : undefined}>
          {step.detail}
        </pre>
      )}
    </li>
  );
});

/** Which rows are expanded, by step index. Stable `toggle` preserves `memo(TraceStepRow)` on sibling rows. */
export function useOpenRows(): readonly [ReadonlySet<number>, (index: number) => void] {
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = useCallback((index: number): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  }, []);
  return [open, toggle];
}

function saveFile(name: string, text: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface TraceCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly onExpand: (id: string) => void;
  /** Content height for an `auto` card, so it grows and shrinks as rows expand. */
  readonly onContentHeight: (id: string, h: number) => void;
  readonly dimmed?: "branch" | "search";
}

/** Native trace card: a header with the step tally and downloads over expandable step rows. No iframe. */
export const TraceCard = memo(function TraceCard({ card, rank, selected, onExpand, onContentHeight, dimmed }: TraceCardProps): ReactElement {
  const trace = useTraceContent(card);
  const [open, toggle] = useOpenRows();
  const contentRef = useRef<HTMLDivElement>(null);
  const auto = isAutoHeight(card);
  const { x, y, w, h } = card.frame;

  useEffect(() => {
    const content = contentRef.current;
    if (!auto || !content || !trace) return;
    const measure = (): void => onContentHeight(card.id, content.offsetHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, [auto, card.id, card.frame.w, card.frame.h, onContentHeight, trace]);

  const steps = trace?.steps ?? [];
  const title = trace?.title ?? card.title;
  const asset = trace?.assetUrl ? assetHref(trace.assetUrl) : null;
  const download = (format: "json" | "jsonl"): void => {
    const file = traceFile(title, steps, format);
    saveFile(file.name, file.text, file.mimeType);
  };
  return (
    <div
      className="card card--trace"
      data-card-id={card.id}
      data-card-kind="trace"
      data-selected={selected || undefined}
      data-dim={dimmed}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      <div className="card-chrome">
        <span className="card-label">
          <span className="card-title">{card.title}</span>
        </span>
        <span className="card-tools">
          <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />
        </span>
      </div>
      <div className="card-body trace-card__scroll">
        <div ref={contentRef} className="trace-card">
          <header className="trace-card__head">
            <span className="trace-card__title">{title}</span>
            {trace && <span className="trace-card__tally">{tallyLabel(tallyTrace(steps))}</span>}
            {steps.length > 0 && (
              <span className="trace-card__downloads" onPointerDown={stop}>
                <button type="button" className="trace-card__download" title="Download steps as JSON" onClick={() => download("json")}>
                  JSON
                </button>
                <button type="button" className="trace-card__download" title="Download steps as JSONL" onClick={() => download("jsonl")}>
                  JSONL
                </button>
              </span>
            )}
            {asset && (
              <a className="trace-card__download" href={asset} download target="_blank" rel="noopener noreferrer" title="Download the full trace file" onPointerDown={stop}>
                Full trace
              </a>
            )}
          </header>
          {!trace && <p className="trace-card__empty">{trace === null ? "Couldn’t load this trace." : "Loading trace…"}</p>}
          {trace && steps.length === 0 && <p className="trace-card__empty">{asset ? "Steps are in the downloadable trace." : "No trace steps."}</p>}
          {steps.length > 0 && (
            <ol className="trace-steps">
              {steps.map((step, i) => (
                <TraceStepRow key={i} index={i} step={step} open={open.has(i)} interactive={selected} onToggle={toggle} />
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
});
