import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { FIXED_NOW, makeCard, makeMark } from "../../test/fakes.ts";
import type { BoardState } from "./board.ts";
import {
  BoardId,
  CreateProjectRequest,
  DEFAULT_BOARD_ID,
  DEFAULT_PROJECT_ID,
  UpdateBoardRequest,
  WorkspaceRegistry,
  applyBoardPatch,
  boardSummaryView,
  newBoardId,
  newProjectId,
  parseBoardId,
  parseProjectId,
  seedRegistry,
  type BoardRecord,
} from "./workspace.ts";

const LATER = "2026-02-01T00:00:00.000Z";
const board: BoardRecord = seedRegistry(FIXED_NOW).boards[0] as BoardRecord;

const stateWith = (overrides: Partial<BoardState>): BoardState => ({
  head: null,
  seq: 0,
  palette: "night",
  cards: [],
  marks: [],
  edges: [],
  agentPrimitives: [],
  canvasShapes: [],
  canvasFrames: [],
  ...overrides,
});

describe("domain/workspace", () => {
  it("seeds project default with board main", () => {
    expect(seedRegistry(FIXED_NOW)).toEqual({
      projects: [{ id: "default", name: "Default", createdAt: FIXED_NOW }],
      boards: [
        {
          id: "main",
          projectId: "default",
          name: "Main",
          settled: false,
          settledAt: null,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
        },
      ],
    });
    expect([DEFAULT_PROJECT_ID, DEFAULT_BOARD_ID]).toEqual(["default", "main"]);
  });

  it("parses slug ids and rejects everything else", () => {
    expect(parseBoardId("retry-flow_2")).toBe("retry-flow_2");
    expect(parseProjectId("auth")).toBe("auth");
    for (const bad of ["", "Auth", "-x", "a b", "x".repeat(65)]) {
      expect(parseBoardId(bad)).toBeNull();
      expect(parseProjectId(bad)).toBeNull();
    }
    expect(parseBoardId("x".repeat(64))).toBe("x".repeat(64));
  });

  it("derives free slugs from names", () => {
    expect(newBoardId("Retry flow", new Set())).toBe("retry-flow");
    expect(newBoardId("Retry flow!", new Set(["retry-flow", "retry-flow-2"]))).toBe("retry-flow-3");
    expect(newBoardId("✨", new Set())).toBe("board");
    expect(newProjectId("  Auth & Billing ", new Set())).toBe("auth-billing");
    expect(newProjectId("", new Set(["project"]))).toBe("project-2");
    expect(newBoardId(`${"a".repeat(47)} b`, new Set())).toBe("a".repeat(47));
    expect(newBoardId("a".repeat(60), new Set())).toBe("a".repeat(48));
  });

  it("validates names: trimmed, 1-80 characters", () => {
    const decode = Schema.decodeUnknownOption(CreateProjectRequest);
    expect(decode({ name: "Auth" })._tag).toBe("Some");
    expect(decode({ name: "x".repeat(80) })._tag).toBe("Some");
    for (const name of ["", " Auth", "Auth ", "x".repeat(81)]) expect(decode({ name })._tag).toBe("None");
    expect(Schema.decodeUnknownOption(UpdateBoardRequest)({ settled: "yes" })._tag).toBe("None");
  });

  it("decodes workspace registries with or without a persisted palette and rejects unknown palettes", () => {
    const decode = Schema.decodeUnknownOption(WorkspaceRegistry);
    const seeded = seedRegistry(FIXED_NOW);
    expect(decode(seeded)._tag).toBe("Some");
    expect(decode({ ...seeded, palette: "peach" })._tag).toBe("Some");
    expect(decode({ ...seeded, palette: "neon" })._tag).toBe("None");
  });

  it("settles, reopens, renames, and moves boards", () => {
    const settled = applyBoardPatch(board, { settled: true }, LATER);
    expect(settled).toEqual({ ...board, settled: true, settledAt: LATER, updatedAt: LATER });
    expect(applyBoardPatch(settled, { settled: true }, "2027-01-01T00:00:00.000Z").settledAt).toBe(LATER);
    expect(applyBoardPatch(settled, { settled: false }, LATER)).toEqual({ ...board, updatedAt: LATER });
    const moved = applyBoardPatch(
      board,
      { name: "Renamed", projectId: parseProjectId("auth") ?? DEFAULT_PROJECT_ID },
      LATER,
    );
    expect(moved).toEqual({ ...board, name: "Renamed", projectId: "auth", updatedAt: LATER });
    expect(applyBoardPatch(board, {}, LATER)).toEqual({ ...board, updatedAt: LATER });
  });

  it("summarizes a board with its card and open-mark counts", () => {
    const state = stateWith({
      cards: [makeCard("a"), makeCard("b")],
      marks: [makeMark("m1"), makeMark("m2", { status: "resolved" }), makeMark("m3")],
    });
    expect(boardSummaryView({ ...board, id: Schema.decodeSync(BoardId)("x") }, state)).toEqual({
      id: "x",
      projectId: "default",
      name: "Main",
      settled: false,
      settledAt: null,
      cardCount: 2,
      openMarks: 2,
      updatedAt: FIXED_NOW,
    });
  });
});
