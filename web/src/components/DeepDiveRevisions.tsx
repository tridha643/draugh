import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { sandboxUrl } from "../engine/server-sync/cardUrls";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import { isCommitSha } from "../../../src/domain/identifiers";
import type { Card } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { Icon } from "../primitives/icons";

function useRevisions(client: DeskClient, card: Card): Revision[] {
  const key = `${card.id}:${card.rev}`;
  const [state, setState] = useState<{ key: string; revs: Revision[] }>({ key: "", revs: [] });
  useEffect(() => {
    let alive = true;
    void client.cardHistory(card).then((revs) => {
      if (alive) setState({ key, revs });
    });
    return () => {
      alive = false;
    };
  }, [client, card.id, card.rev, key]);
  return state.key === key ? state.revs : [];
}

interface ComparePair {
  readonly baseline: Revision;
  readonly latest: Revision;
}

function comparePair(revisions: readonly Revision[], current: number, comparable: boolean): ComparePair | null {
  const latestIndex = revisions.length - 1;
  const baseline = revisions[current === latestIndex ? current - 1 : current];
  const latest = revisions[latestIndex];
  return comparable && baseline && latest && isCommitSha(baseline.sha) && isCommitSha(latest.sha) ? { baseline, latest } : null;
}

function revisionView(revisions: readonly Revision[], revIndex: number | null, comparable: boolean, compareOn: boolean) {
  const latestIndex = revisions.length - 1;
  const current = revIndex ?? latestIndex;
  const pair = comparePair(revisions, current, comparable);
  const compare = compareOn ? pair : null;
  return {
    latestIndex,
    current,
    canCompare: pair !== null,
    compare,
    rev: compare ? compare.latest : revisions[current],
    viewingOlder: revisions.length > 0 && current !== latestIndex,
    stageLatest: !compare && (revIndex === null || (revisions.length > 0 && current === latestIndex)),
  };
}

export function useRevisionView(client: DeskClient, card: Card, comparable: boolean) {
  const revisions = useRevisions(client, card);
  const [revPick, setRevPick] = useState<{ readonly key: string; readonly index: number } | null>(null);
  const revKey = `${card.id}:${card.rev}`;
  const revIndex = revPick?.key === revKey ? revPick.index : null;
  const [compareKey, setCompareKey] = useState<string | null>(null);
  const revsRef = useRef<HTMLElement>(null);
  const view = revisionView(revisions, revIndex, comparable, compareKey === revKey);
  const { current, latestIndex } = view;

  useLayoutEffect(() => {
    const strip = revsRef.current;
    const pill = strip?.querySelector<HTMLElement>("[data-active]");
    if (!strip || !pill) return;
    const pad = 12;
    if (pill.offsetLeft - pad < strip.scrollLeft) strip.scrollLeft = pill.offsetLeft - pad;
    else if (pill.offsetLeft + pill.offsetWidth + pad > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = pill.offsetLeft + pill.offsetWidth + pad - strip.clientWidth;
  }, [current, revisions.length]);

  return {
    ...view,
    revisions,
    revsRef,
    pick: (i: number): void => {
      if (i === latestIndex) setCompareKey(null);
      setRevPick({ key: revKey, index: i });
    },
    toggleCompare: (): void => setCompareKey(view.compare ? null : revKey),
    reset: (): void => {
      setRevPick(null);
      setCompareKey(null);
    },
  };
}
export type RevisionView = ReturnType<typeof useRevisionView>;

export function useCompareSplit() {
  const [difference, setDifference] = useState(true);
  const split = useRef(50);
  const earlierRef = useRef<HTMLIFrameElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const moveSplit = (value: number) => {
    split.current = value;
    if (earlierRef.current) earlierRef.current.style.clipPath = `inset(0 ${100 - value}% 0 0)`;
    if (dividerRef.current) dividerRef.current.style.transform = `translateX(${value}%)`;
  };
  return { difference, setDifference, split, earlierRef, dividerRef, moveSplit };
}
export type CompareSplit = ReturnType<typeof useCompareSplit>;

function RevisionStrip({ view }: { readonly view: RevisionView }): ReactElement {
  const { revisions, revsRef, compare, current, pick } = view;
  return (
    <nav
      ref={revsRef}
      className="dive-revs"
      aria-label="Revisions"
      onWheel={(e) => {
        const isPlainMouseWheel = e.deltaX === 0;
        if (isPlainMouseWheel) e.currentTarget.scrollLeft += e.deltaY;
      }}
    >
      {revisions.map((r, i) => {
        const active = compare ? r === compare.baseline : i === current;
        return (
          <button
            key={r.sha}
            type="button"
            className="rev-pill"
            data-active={active || undefined}
            title={r.at ? `${r.label} · ${r.at}` : r.label}
            aria-pressed={active}
            onClick={() => pick(i)}
          >
            {r.label}
          </button>
        );
      })}
    </nav>
  );
}

function revertTarget(view: RevisionView, isFrame: boolean, online: boolean): Revision | null {
  const { compare, viewingOlder, rev } = view;
  return !compare && isFrame && viewingOlder && rev !== undefined && online && isCommitSha(rev.sha) ? rev : null;
}

export function RevisionControls({
  view,
  isFrame,
  online,
  reverting,
  onRevert,
}: {
  readonly view: RevisionView;
  readonly isFrame: boolean;
  readonly online: boolean;
  readonly reverting: boolean;
  readonly onRevert: (target: Revision) => void;
}): ReactElement {
  const comparing = view.compare !== null;
  const target = revertTarget(view, isFrame, online);
  return (
    <>
      {isFrame && view.revisions.length > 0 && <RevisionStrip view={view} />}
      {view.canCompare && (
        <button type="button" className="dive-revert dive-toggle" aria-pressed={comparing}
          title="Compare an earlier version with the latest" onClick={view.toggleCompare}>
          <Icon name={comparing ? "check" : "compare"} size={15} />{comparing ? "Done" : "Compare"}
        </button>
      )}
      {target && (
        <button type="button" className="dive-revert" disabled={reverting} onClick={() => onRevert(target)}>
          Revert to this version
        </button>
      )}
    </>
  );
}

export function CompareBar({ pair, split }: { readonly pair: ComparePair; readonly split: CompareSplit }): ReactElement {
  const { difference, setDifference } = split;
  return (
    <div className="dive-compare">
      <div role="group" aria-label="Comparison mode">
        <button type="button" aria-pressed={difference} onClick={() => setDifference(true)}>Changes</button>
        <button type="button" aria-pressed={!difference} onClick={() => setDifference(false)}>Split</button>
      </div>
      <div className="dive-compare__pair">
        <span>{pair.baseline.label}</span>
        {difference ? <span>Unchanged areas are black</span> :
          <input type="range" aria-label="Revision split" defaultValue={split.split.current} onChange={(event) => split.moveSplit(event.target.valueAsNumber)} />}
        <span>{pair.latest.label}</span>
      </div>
    </div>
  );
}

export function CompareLayers({ card, palette, baseline, split }: { readonly card: Card; readonly palette: Palette; readonly baseline: Revision; readonly split: CompareSplit }): ReactElement {
  const { difference, earlierRef, dividerRef } = split;
  return (
    <>
      <iframe
        key={baseline.sha}
        ref={earlierRef}
        className="dive-baseline"
        title={`Earlier revision ${baseline.label}`}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        tabIndex={-1}
        src={sandboxUrl(card, palette, baseline.sha)}
        style={difference ? { mixBlendMode: "difference" } : { clipPath: `inset(0 ${100 - split.split.current}% 0 0)` }}
      />
      {!difference && <div ref={dividerRef} className="dive-divider" style={{ transform: `translateX(${split.split.current}%)` }} />}
    </>
  );
}
