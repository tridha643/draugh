import { describe, expect, it } from "vitest";
import {
  canRedo,
  canUndo,
  commitVersioned,
  createVersionedHistory,
  mapVersioned,
  rebaseVersioned,
  replacePresent,
  stepVersioned,
} from "./boardHistory";
import { commitHistory, createHistory, rebaseHistory, redoHistory, undoHistory } from "./boardHistory.reference";

describe("⌘Z / ⌘⇧Z command stack", () => {
  it("undoes and redoes snapshots", () => {
    let h = createHistory(1);
    h = commitHistory(h, 2);
    h = commitHistory(h, 3);
    expect(canUndo(h)).toBe(true);
    h = undoHistory(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(true);
    h = redoHistory(h);
    expect(h.present).toBe(3);
  });

  it("clears redo on a new commit and ignores no-op commits", () => {
    let h = commitHistory(commitHistory(createHistory("a"), "b"), "c");
    h = undoHistory(h);
    h = commitHistory(h, "d");
    expect(canRedo(h)).toBe(false);
    expect(commitHistory(h, h.present)).toBe(h);
    expect(undoHistory(createHistory(0))).toEqual(createHistory(0));
  });

  it("caps history length", () => {
    let h = createHistory(0);
    for (let i = 1; i <= 10; i++) h = commitHistory(h, i, 3);
    expect(h.past).toEqual([7, 8, 9]);
  });

  it("rebase applies remote changes to every snapshot", () => {
    const h = undoHistory(commitHistory(commitHistory(createHistory(1), 2), 3));
    expect(rebaseHistory(h, (n) => n * 10)).toEqual({ past: [10], present: 20, future: [30] });
  });

  it("versioned history reconciles dormant snapshots only on undo/redo and preserves stack order on rebaseVersioned", () => {
    type State = { readonly local: number; readonly remote: number };
    type Remote = { readonly remoteEpoch: number };
    const EMPTY_REMOTE: Remote = { remoteEpoch: 0 };
    let reconcileCalls = 0;
    const reconcile = (snap: State, snapVersion: number, ref: State, remote: Remote): State => {
      reconcileCalls += 1;
      return remote.remoteEpoch > snapVersion ? { ...snap, remote: ref.remote } : snap;
    };

    let h = createVersionedHistory<State, Remote>({ local: 0, remote: 0 }, EMPTY_REMOTE);
    for (let i = 1; i <= 5; i++) h = commitVersioned(h, { local: i, remote: 0 }, 3);
    expect(h.past.map((e) => e.value.local)).toEqual([2, 3, 4]);
    expect(canUndo(h)).toBe(true);
    expect(canRedo(h)).toBe(false);
    expect(commitVersioned(h, h.present)).toBe(h);

    // Remote update advances present and version without touching dormant past snapshots.
    const pastBefore = h.past;
    h = replacePresent(h, { ...h.present, remote: 99 }, { remoteEpoch: h.version + 1 }, true);
    expect(h.past).toBe(pastBefore);
    expect(reconcileCalls).toBe(0);
    expect(replacePresent(h, h.present)).toBe(h);

    // Stepping undo reconciles only the single popped snapshot.
    h = stepVersioned(h, "undo", reconcile);
    expect(reconcileCalls).toBe(1);
    expect(h.present).toEqual({ local: 4, remote: 99 });
    expect(canRedo(h)).toBe(true);

    // Stepping redo back to an already-current snapshot skips reconciliation completely.
    h = stepVersioned(h, "redo", reconcile);
    expect(reconcileCalls).toBe(1);
    expect(h.present).toEqual({ local: 5, remote: 99 });

    // mapVersioned preserves each snapshot's remote version and identity on no-op.
    expect(mapVersioned(h, (s) => s)).toBe(h);
    const mapped = mapVersioned(h, (s) => ({ ...s, local: s.local + 10 }));
    expect(mapped.present).toEqual({ local: 15, remote: 99 });
    expect(mapped.past.map((e) => [e.value.local, e.version])).toEqual([[12, 0], [13, 0], [14, 1]]);

    // rebaseVersioned materializes stale snapshots in stack order (backwards from present) and resets remote.
    type SetState = { readonly items: readonly string[] };
    type SetRemote = { readonly addedEpoch: number };
    const setReconcile = (snap: SetState, snapVersion: number, ref: SetState, r: SetRemote): SetState => {
      if (r.addedEpoch <= snapVersion || !ref.items.includes("r") || snap.items.includes("r")) return snap;
      return { items: [...snap.items, "r"] };
    };
    let sh = createVersionedHistory<SetState, SetRemote>({ items: ["a"] }, { addedEpoch: 0 });
    sh = commitVersioned(sh, { items: ["a", "b"] });
    sh = replacePresent(sh, { items: ["a", "b", "r"] }, { addedEpoch: 1 }, true);
    // User locally removes remote item "r" at version 1; past[1] still holds "r" at version 1.
    sh = commitVersioned(sh, { items: ["a", "b"] });
    const materialized = rebaseVersioned(sh, (s) => s, setReconcile, { addedEpoch: 0 });
    expect(materialized.past.map((e) => e.value.items)).toEqual([["a", "r"], ["a", "b", "r"]]);
    expect(materialized.present.items).toEqual(["a", "b"]);
    expect(materialized.remote).toEqual({ addedEpoch: 0 });
  });
});
