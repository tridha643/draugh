import { describe, expect, it } from "vitest";
import { initialBoardId, patchBoard, projectGroups, searchWithBoard, settledBoards, sidebarOpenDefault, toWorkspace, type Workspace } from "./workspace";

const board = (id: string, projectId: string, settled = false) => ({ id, projectId, name: id, settled, cardCount: 1, openMarks: 0 });

const ws: Workspace = {
  projects: [
    { id: "default", name: "Default" },
    { id: "auth", name: "Auth" },
  ],
  boards: [board("main", "default"), board("retry-flow", "auth"), board("old", "auth", true)],
};

describe("workspace", () => {
  it("parses GET /v1/workspace, dropping malformed rows and invalid palettes", () => {
    expect(
      toWorkspace({
        projects: [{ id: "auth" }, 3],
        boards: [{ id: "x", projectId: "auth", settled: true, cardCount: "2" }, { id: "y" }],
        palette: "peach",
      }),
    ).toEqual({
      projects: [{ id: "auth", name: "auth" }],
      boards: [{ id: "x", projectId: "auth", name: "x", settled: true, cardCount: 0, openMarks: 0 }],
      palette: "peach",
    });
    expect(toWorkspace({ projects: [], boards: [], palette: "neon" })).toEqual({ projects: [], boards: [] });
    expect(toWorkspace({ projects: [] })).toBeNull();
    expect(toWorkspace(null)).toBeNull();
  });

  it("groups boards under their projects, splitting settled ones, and hides pending deletes", () => {
    expect(projectGroups(ws).map((g) => [g.project.id, g.active.map((b) => b.id), g.settled.map((b) => b.id)])).toEqual([
      ["default", ["main"], []],
      ["auth", ["retry-flow"], ["old"]],
    ]);
    expect(projectGroups(ws, new Set(["retry-flow"]))[1]?.active).toEqual([]);
    expect(projectGroups(ws, new Set(["project:auth"])).map((g) => g.project.id)).toEqual(["default"]);
  });

  it("collects settled boards across all visible projects into one unified list", () => {
    const multi: Workspace = {
      projects: [
        { id: "default", name: "Default" },
        { id: "auth", name: "Auth" },
        { id: "billing", name: "Billing" },
      ],
      boards: [
        board("main", "default"),
        board("archive-1", "default", true),
        board("retry-flow", "auth"),
        board("old", "auth", true),
        board("legacy-pay", "billing", true),
      ],
    };
    expect(settledBoards(projectGroups(multi)).map((s) => [s.board.id, s.projectName])).toEqual([
      ["archive-1", "Default"],
      ["old", "Auth"],
      ["legacy-pay", "Billing"],
    ]);
    expect(settledBoards(projectGroups(multi, new Set(["old", "project:billing"]))).map((s) => s.board.id)).toEqual(["archive-1"]);
  });

  it("patches one board", () => {
    expect(patchBoard(ws, "retry-flow", { settled: true }).boards.map((b) => b.settled)).toEqual([false, true, true]);
  });

  it("opens ?board= first, then the stored board, then main", () => {
    expect(initialBoardId("?board=retry-flow", "old")).toBe("retry-flow");
    expect(initialBoardId("?palette=peach", "old")).toBe("old");
    expect(initialBoardId("", null)).toBe("main");
  });

  it("writes the board into the url, keeping other params and dropping it for main", () => {
    expect(searchWithBoard("?palette=peach", "retry-flow")).toBe("?palette=peach&board=retry-flow");
    expect(searchWithBoard("?board=retry-flow&palette=peach", "main")).toBe("?palette=peach");
    expect(searchWithBoard("?board=retry-flow", "main")).toBe("");
  });

  it("opens the sidebar on wide viewports unless the viewer chose otherwise", () => {
    expect(sidebarOpenDefault(null, 1280)).toBe(true);
    expect(sidebarOpenDefault(null, 1023)).toBe(false);
    expect(sidebarOpenDefault("0", 1280)).toBe(false);
    expect(sidebarOpenDefault("1", 800)).toBe(true);
    expect(sidebarOpenDefault("1", 768)).toBe(false);
    expect(sidebarOpenDefault(null, 600)).toBe(false);
  });
});
