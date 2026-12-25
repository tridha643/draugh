import { AccountButton } from "./LoginGate";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";
import { blocksWorkspaceShortcut } from "../hooks/workspaceShortcuts";
import { isNewBoardKey, settledBoards, type ProjectGroup } from "../engine/workspace";
import { Icon } from "../primitives/icons";
import { usePresence, useSwipeDismiss } from "./motion";
import { Logo } from "./Logo";
import { BoardFilter } from "./BoardFilter";
import { type ProjectListProps, ProjectSection } from "./ProjectSection";
import { RecentButton } from "./RecentButton";
import { SettledBoards } from "./SettledBoards";
import { SidebarNameInput } from "./SidebarNameInput";
import type { SidebarEdit, SidebarMenu } from "./sidebarEdit";
import { orderProjectGroups, matchesBoardQuery } from "./sidebarGroups";
import { sidebarRenameTarget, toggleSidebarRow, sidebarKeyRow, SIDEBAR_ROW_STEP, focusSidebarRow } from "./sidebarRowKeys";
import { SIDEBAR_TOGGLE_LABEL } from "./sidebarShortcuts";
import type { ThemePickerProps } from "./ThemePicker";

export interface WorkspaceSidebarProps extends ProjectListProps, ThemePickerProps {
  readonly groups: readonly ProjectGroup[];
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onCreateProject: (name: string) => void;
  readonly hideBrand?: boolean;
  readonly onOpenFeed: () => void;
}

export const WorkspaceSidebar = memo(function WorkspaceSidebar(props: WorkspaceSidebarProps): ReactElement {
  const { groups, activeBoardId, unread, open, onToggle, onCreateProject, onOpenFeed } = props;
  const [editing, setEditing] = useState<SidebarEdit | null>(null);
  const [openMenu, setOpenMenu] = useState<SidebarMenu | null>(null);
  const [query, setQuery] = useState("");
  const trimmedQuery = query.trim().toLowerCase();
  const filtering = trimmedQuery.length > 0;

  const sortedGroups = useMemo(() => orderProjectGroups(groups), [groups]);
  const visibleGroups = useMemo(() => {
    if (!filtering) return sortedGroups;
    return sortedGroups
      .map((g) => ({
        ...g,
        active: g.active.filter((b) => matchesBoardQuery(trimmedQuery, b.name, g.project.name)),
      }))
      .filter((g) => g.active.length > 0 || g.project.name.toLowerCase().includes(trimmedQuery));
  }, [sortedGroups, filtering, trimmedQuery]);

  const allSettled = useMemo(() => settledBoards(groups), [groups]);
  const visibleSettled = useMemo(
    () => (filtering ? allSettled.filter(({ board, projectName }) => matchesBoardQuery(trimmedQuery, board.name, projectName)) : allSettled),
    [allSettled, filtering, trimmedQuery],
  );

  const [settledOpen, setSettledOpen] = useState(false);
  const activeIsSettled = allSettled.some(({ board }) => board.id === activeBoardId);
  useEffect(() => {
    if (activeIsSettled) setSettledOpen(true);
  }, [activeBoardId, activeIsSettled]);

  useEffect(() => {
    if (!openMenu) return;
    if (!open) {
      setOpenMenu(null);
      return;
    }
    const dismiss = (e: PointerEvent): void => {
      const target = e.target as Element | null;
      if (!target?.closest(".ws-menu, .ws-board__more, .ws-project__actions")) setOpenMenu(null);
    };
    window.addEventListener("pointerdown", dismiss, true);
    return () => window.removeEventListener("pointerdown", dismiss, true);
  }, [openMenu, open]);

  const activeProjectId = groups.find((g) => [...g.active, ...g.settled].some((b) => b.id === activeBoardId))?.project.id ?? DEFAULT_PROJECT_SLUG;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!isNewBoardKey(e) || blocksWorkspaceShortcut(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!open) onToggle();
      setOpenMenu(null);
      setQuery("");
      setEditing({ kind: "new-board", projectId: activeProjectId });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onToggle, activeProjectId]);

  const showProjectTag = groups.length > 1;
  const hasNonDefaultActive = groups.some((g) => g.project.id !== DEFAULT_PROJECT_SLUG && g.active.length > 0);
  const railShown = usePresence(open);
  const railRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const swipe = useSwipeDismiss(railRef, onToggle);
  const leaving = !open;

  const dismissTop = (): void => {
    if (openMenu) setOpenMenu(null);
    else if (filtering) setQuery("");
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const onRowKey = (e: KeyboardEvent<HTMLElement>, row: HTMLElement): boolean => {
    if (e.key === "F2") {
      const next = sidebarRenameTarget(row);
      if (next) {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenu(null);
        setEditing(next);
      }
      return true;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return false;
    e.preventDefault();
    e.stopPropagation();
    toggleSidebarRow(row, e.key);
    return true;
  };

  const onRailKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      dismissTop();
      return;
    }
    if (editing) return;
    const row = sidebarKeyRow(e);
    if (row && onRowKey(e, row)) return;
    const delta = SIDEBAR_ROW_STEP.get(e.key);
    if (delta === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    focusSidebarRow(scrollRef.current, delta);
  };

  const toggle = (
    <button
      type="button"
      className="ws-toggle"
      data-sidebar-toggle=""
      title={SIDEBAR_TOGGLE_LABEL}
      aria-label={unread.size > 0 ? `${SIDEBAR_TOGGLE_LABEL}, ${unread.size} boards with new activity` : SIDEBAR_TOGGLE_LABEL}
      aria-expanded={false}
      onClick={onToggle}
    >
      <Icon name="sidebar" size={16} />
      {unread.size > 0 && <span className="ws-unread-dot ws-toggle__dot" aria-hidden="true" />}
    </button>
  );
  if (!railShown) return toggle;
  const effectiveSettledOpen = filtering ? visibleSettled.length > 0 : settledOpen;
  const noMatches = filtering && visibleGroups.length === 0 && visibleSettled.length === 0;

  return (
    <>
      {leaving && toggle}
      <div
        className="ws-scrim"
        aria-hidden="true"
        data-leaving={leaving || undefined}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onToggle}
      />
      <nav
        ref={railRef}
        className="ws-rail"
        data-toolbar-avoid=""
        data-leaving={leaving || undefined}
        inert={leaving}
        aria-label="Projects and boards"
        onKeyDown={onRailKeyDown}
        {...swipe}
        onPointerDown={(e) => {
          e.stopPropagation();
          swipe.onPointerDown(e);
        }}
      >
        <header className="ws-head">
          {!props.hideBrand && <span className="ws-brand"><Logo size={22} />Draugh</span>}
          <button
            type="button"
            className="ws-icon-btn"
            data-sidebar-toggle=""
            title={SIDEBAR_TOGGLE_LABEL}
            aria-label={SIDEBAR_TOGGLE_LABEL}
            aria-expanded
            onClick={onToggle}
          >
            <Icon name="sidebar" size={14} />
          </button>
        </header>

        <BoardFilter query={query} filtering={filtering} setQuery={setQuery} />
        <RecentButton unreadCount={unread.size} onOpen={onOpenFeed} />

        <div ref={scrollRef} className="ws-scroll">
          {editing?.kind === "new-project" && (
            <div className="ws-project__row" data-editing="">
              <SidebarNameInput
                label="Project name"
                onCommit={(name) => {
                  setEditing(null);
                  onCreateProject(name);
                }}
                onCancel={() => setEditing(null)}
              />
            </div>
          )}
          {visibleGroups.map((group) => (
            <ProjectSection
              key={group.project.id}
              {...props}
              group={group}
              defaultCollapsed={group.project.id === DEFAULT_PROJECT_SLUG && group.active.length === 0 && hasNonDefaultActive}
              filtering={filtering}
              editing={editing}
              setEditing={setEditing}
              openMenu={openMenu}
              setOpenMenu={setOpenMenu}
            />
          ))}
          {visibleSettled.length > 0 && (
            <SettledBoards
              {...props}
              boards={visibleSettled}
              open={effectiveSettledOpen}
              onToggleOpen={() => setSettledOpen((o) => !o)}
              showProjectTag={showProjectTag}
              editing={editing}
              setEditing={setEditing}
              openMenu={openMenu}
              setOpenMenu={setOpenMenu}
            />
          )}
          {noMatches && <p className="ws-empty ws-empty--filter">No boards match “{query.trim()}”</p>}
        </div>

        <footer className="ws-foot">
          <button
            type="button"
            className="ws-foot__new"
            onClick={() => {
              setOpenMenu(null);
              setEditing({ kind: "new-project" });
            }}
          >
            <Icon name="plus" size={14} />
            <span>New project</span>
          </button>
        </footer>
        <AccountButton palette={props.palette} onPalette={props.onPalette} />
      </nav>
    </>
  );
});
