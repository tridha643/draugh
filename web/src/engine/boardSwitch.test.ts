import { describe, expect, it } from "vitest";
import { isOwnFrameSource, parseBridgeMessage } from "./bridge";
import { toLineRange, toMark, type DeskEvent } from "./boardSync";
import { lineRangeLabel } from "./notes";
import {
  adjacentBoardId,
  isNewBoardKey,
  boardActivityOf,
  boardJumpIndex,
  boardOrder,
  boardSwitchStep,
  markSeen,
  nextUnread,
  projectGroups,
  relativeAge,
  toFeed,
  unreadTitle,
  type Workspace,
} from "./workspace";

const board = (id: string, projectId: string, settled = false) => ({ id, projectId, name: id, settled, cardCount: 1, openMarks: 0 });
const ws: Workspace = {
  projects: [
    { id: "default", name: "Default" },
    { id: "auth", name: "Auth" },
  ],
  boards: [board("main", "default"), board("old", "default", true), board("retry", "auth"), board("login", "auth")],
};
const groups = projectGroups(ws);

const key = (over: Partial<Parameters<typeof boardSwitchStep>[0]>) => ({ key: "", code: "", metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...over });

const signal = (data: Record<string, unknown>): DeskEvent => ({ seq: 0, type: "workspace.updated", data });

describe("board switching", () => {
  it("walks boards in sidebar order: active boards by project, then settled", () => {
    expect(boardOrder(groups)).toEqual(["main", "retry", "login", "old"]);
    expect(adjacentBoardId(groups, "main", 1)).toBe("retry");
    expect(adjacentBoardId(groups, "login", 1)).toBe("old");
    expect(adjacentBoardId(groups, "retry", -1)).toBe("main");
    expect(adjacentBoardId(groups, "main", -1)).toBeNull();
    expect(adjacentBoardId(groups, "old", 1)).toBeNull();
    expect(adjacentBoardId(groups, "gone", 1)).toBe("main");
    expect(adjacentBoardId([], "main", 1)).toBeNull();
  });

  it("reads Cmd+Option+Up/Down and Alt+[ / Alt+] and nothing else", () => {
    expect(boardSwitchStep(key({ key: "ArrowUp", metaKey: true, altKey: true }))).toBe(-1);
    expect(boardSwitchStep(key({ key: "ArrowDown", metaKey: true, altKey: true }))).toBe(1);
    expect(boardSwitchStep(key({ code: "BracketLeft", altKey: true }))).toBe(-1);
    expect(boardSwitchStep(key({ code: "BracketRight", altKey: true }))).toBe(1);
    expect(boardSwitchStep(key({ key: "ArrowUp", metaKey: true }))).toBe(0);
    expect(boardSwitchStep(key({ key: "ArrowUp", metaKey: true, altKey: true, shiftKey: true }))).toBe(0);
    expect(boardSwitchStep(key({ key: "ArrowUp", metaKey: true, altKey: true, ctrlKey: true }))).toBe(0);
    expect(boardSwitchStep(key({ key: "ArrowLeft", metaKey: true, altKey: true }))).toBe(0);
    expect(boardSwitchStep(key({ code: "BracketLeft", altKey: true, metaKey: true }))).toBe(0);
    expect(boardSwitchStep(key({ code: "BracketLeft" }))).toBe(0);
  });

  it("parses desk:switch-board from the card bridge and trusts only page iframes", () => {
    expect(parseBridgeMessage({ type: "desk:switch-board", step: -1 })).toEqual({ kind: "switch-board", step: -1 });
    expect(parseBridgeMessage({ type: "desk:switch-board", step: 1 })).toEqual({ kind: "switch-board", step: 1 });
    expect(parseBridgeMessage({ type: "desk:switch-board", step: 2 })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:switch-board" })).toBeNull();
    const win = {} as Window;
    const frames = [{ contentWindow: {} }, { contentWindow: win }] as unknown as HTMLIFrameElement[];
    expect(isOwnFrameSource(win, frames)).toBe(true);
    expect(isOwnFrameSource({} as Window, frames)).toBe(false);
    expect(isOwnFrameSource(null, frames)).toBe(false);
  });
});

describe("unread board activity", () => {
  it("reads which board a workspace.updated event reports and whether an agent caused it", () => {
    expect(boardActivityOf(signal({ boardId: "retry", authorKind: "agent" }))).toEqual({ boardId: "retry", agent: true });
    expect(boardActivityOf(signal({ boardId: "retry", authorKind: "human" }))).toEqual({ boardId: "retry", agent: false });
    expect(boardActivityOf(signal({ boardId: "retry", authorKind: "human", marksOnly: true }))).toEqual({ boardId: "retry", agent: false, marksOnly: true });
    expect(boardActivityOf(signal({ instance: "tri@mac" }))).toBeNull();
    expect(boardActivityOf(signal({ boardId: "" }))).toBeNull();
    expect(boardActivityOf({ seq: 3, type: "card.written", data: { boardId: "retry" } })).toBeNull();
  });

  it("badges background boards with agent activity and clears a board once opened", () => {
    const none: ReadonlySet<string> = new Set();
    const one = nextUnread(none, { boardId: "retry", agent: true }, "main");
    expect([...one]).toEqual(["retry"]);
    expect(nextUnread(one, { boardId: "retry", agent: true }, "main")).toBe(one);
    expect(nextUnread(none, { boardId: "retry", agent: false }, "main")).toBe(none);
    expect(nextUnread(none, { boardId: "main", agent: true }, "main")).toBe(none);
    expect([...markSeen(one, "retry")]).toEqual([]);
    expect(markSeen(one, "main")).toBe(one);
  });

  it("prefixes the tab title with the unread count", () => {
    expect(unreadTitle("Draugh", 0)).toBe("Draugh");
    expect(unreadTitle("Draugh", 2)).toBe("(2) Draugh");
  });
});

describe("cross-board feed", () => {
  it("parses /v1/feed items and drops rows without board or card ids", () => {
    expect(
      toFeed({
        items: [
          { boardId: "retry", boardName: "Retry", projectId: "auth", cardId: "plan", title: "Plan", kind: "md", updatedAt: "2026-12-08T10:00:00.000Z" },
          { boardId: "main", cardId: "x" },
          { cardId: "orphan" },
          null,
        ],
      }),
    ).toEqual([
      { boardId: "retry", boardName: "Retry", projectId: "auth", cardId: "plan", title: "Plan", kind: "md", updatedAt: "2026-12-08T10:00:00.000Z" },
      { boardId: "main", boardName: "main", projectId: "default", cardId: "x", title: "x", kind: "html", updatedAt: "" },
    ]);
    expect(toFeed({ cards: [] })).toBeNull();
    expect(toFeed(null)).toBeNull();
  });

  it("formats short relative ages", () => {
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    expect(relativeAge("2026-12-08T11:59:30.000Z", now)).toBe("just now");
    expect(relativeAge("2026-12-08T11:55:00.000Z", now)).toBe("5m ago");
    expect(relativeAge("2026-12-08T09:00:00.000Z", now)).toBe("3h ago");
    expect(relativeAge("2026-12-06T12:00:00.000Z", now)).toBe("2d ago");
    expect(relativeAge("", now)).toBe("");
  });
});

describe("review line ranges", () => {
  it("parses forward positive integer ranges onto marks", () => {
    expect(toLineRange({ start: 12, end: 24 })).toEqual({ start: 12, end: 24 });
    expect(toLineRange({ start: 7, end: 7 })).toEqual({ start: 7, end: 7 });
    for (const bad of [{ start: 0, end: 3 }, { start: 5, end: 4 }, { start: 1.5, end: 3 }, { start: "1", end: 3 }, null]) expect(toLineRange(bad)).toBeUndefined();
    expect(toMark({ id: "m1", text: "", lineRange: { start: 3, end: 9 } })?.lineRange).toEqual({ start: 3, end: 9 });
    expect(toMark({ id: "m1", text: "" })).not.toHaveProperty("lineRange");
  });

  it("labels a range L12–L24 and a single line L7", () => {
    expect(lineRangeLabel({ start: 12, end: 24 })).toBe("L12–L24");
    expect(lineRangeLabel({ start: 7, end: 7 })).toBe("L7");
  });

  it("jumps by Alt+digit position, by physical key, and ignores Cmd/Ctrl/Shift and the plain tool digits", () => {
    expect(boardJumpIndex(key({ altKey: true, key: "¡", code: "Digit1" }))).toBe(0);
    expect(boardJumpIndex(key({ altKey: true, key: "9", code: "Digit9" }))).toBe(8);
    for (const over of [{ code: "Digit0" }, { code: "Digit1", altKey: false }, { code: "Digit1", metaKey: true }, { code: "Digit1", ctrlKey: true }, { code: "Digit1", shiftKey: true }]) {
      expect(boardJumpIndex(key({ altKey: true, ...over }))).toBeNull();
    }
  });

  it("asks for a new board on Alt+N only, leaving plain N to the sticky-note tool", () => {
    expect(isNewBoardKey(key({ altKey: true, key: "˜", code: "KeyN" }))).toBe(true);
    expect(isNewBoardKey(key({ key: "n", code: "KeyN" }))).toBe(false);
    expect(isNewBoardKey(key({ altKey: true, metaKey: true, code: "KeyN" }))).toBe(false);
  });
});
