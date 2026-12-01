import { useState, type ReactElement } from "react";
import { PALETTES, type ConnectionStatus, type Palette, type Tool } from "../types";
import { Icon, IconButton, type IconName } from "./icons";

interface ToolSpec {
  readonly tool: Tool;
  readonly icon: IconName;
  readonly label: string;
  readonly key: string;
}

export const CORE_TOOLS: readonly ToolSpec[] = [
  { tool: "select", icon: "select", label: "Select", key: "V" },
  { tool: "pen", icon: "pen", label: "Pen", key: "P" },
  { tool: "arrow", icon: "arrow", label: "Arrow", key: "A" },
  { tool: "note", icon: "note", label: "Note", key: "N" },
];

export const SECONDARY_TOOLS: readonly ToolSpec[] = [
  { tool: "hand", icon: "hand", label: "Hand", key: "H" },
  { tool: "rect", icon: "rect", label: "Rectangle", key: "R" },
  { tool: "oval", icon: "oval", label: "Oval", key: "O" },
  { tool: "line", icon: "line", label: "Line", key: "L" },
  { tool: "text", icon: "text", label: "Text", key: "T" },
  { tool: "erase", icon: "erase", label: "Erase", key: "E" },
];

export const TOOL_KEYS: ReadonlyMap<string, Tool> = new Map([...CORE_TOOLS, ...SECONDARY_TOOLS].map((t) => [t.key.toLowerCase(), t.tool]));

type DockState = "collapsed" | "expanded" | "tucked";

function ToolButton({ spec, tool, onTool }: { spec: ToolSpec; tool: Tool; onTool: (t: Tool) => void }): ReactElement {
  return <IconButton icon={spec.icon} label={`${spec.label} (${spec.key})`} active={tool === spec.tool} onClick={() => onTool(spec.tool)} />;
}

export function CollapsibleDock({ tool, onTool }: { readonly tool: Tool; readonly onTool: (t: Tool) => void }): ReactElement {
  const [state, setState] = useState<DockState>(() => (SECONDARY_TOOLS.some((s) => s.tool === tool) ? "expanded" : "collapsed"));
  const current = [...CORE_TOOLS, ...SECONDARY_TOOLS].find((s) => s.tool === tool) ?? CORE_TOOLS[0];

  if (state === "tucked") {
    return (
      <div className="dock dock--tucked" role="toolbar" aria-label="Tools (tucked)">
        <button type="button" className="dock-pill" title="Show tools" aria-label="Show tools" onClick={() => setState("collapsed")}>
          {current && <Icon name={current.icon} size={16} />}
          <Icon name="untuck" size={16} />
        </button>
      </div>
    );
  }

  const expanded = state === "expanded";
  return (
    <div className="dock" role="toolbar" aria-label="Tools">
      {CORE_TOOLS.map((spec) => (
        <ToolButton key={spec.tool} spec={spec} tool={tool} onTool={onTool} />
      ))}
      <span className="dock-rule" aria-hidden="true" />
      {expanded && SECONDARY_TOOLS.map((spec) => <ToolButton key={spec.tool} spec={spec} tool={tool} onTool={onTool} />)}
      {expanded ? (
        <IconButton icon="collapse" label="Fewer tools" onClick={() => setState("collapsed")} />
      ) : (
        <IconButton icon="plus" label="More tools" onClick={() => setState("expanded")} />
      )}
      <IconButton icon="tuck" label="Tuck dock away" onClick={() => setState("tucked")} />
    </div>
  );
}

interface ViewControlsProps {
  readonly zoom: string;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
  readonly onFit: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export function ViewControls(p: ViewControlsProps): ReactElement {
  return (
    <div className="view-controls" role="toolbar" aria-label="View">
      <IconButton icon="minus" label="Zoom out (⌘−)" onClick={p.onZoomOut} />
      <button type="button" className="zoom-readout" title="Reset to 100%" aria-label={`Zoom ${p.zoom}, reset to 100%`} onClick={p.onZoomReset}>
        {p.zoom}
      </button>
      <IconButton icon="plus" label="Zoom in (⌘=)" onClick={p.onZoomIn} />
      <IconButton icon="fit" label="Fit board (⇧1)" onClick={p.onFit} />
      <span className="dock-rule" aria-hidden="true" />
      <IconButton icon="undo" label="Undo (⌘Z)" onClick={p.onUndo} disabled={!p.canUndo} />
      <IconButton icon="redo" label="Redo (⌘⇧Z)" onClick={p.onRedo} disabled={!p.canRedo} />
    </div>
  );
}

const PALETTE_LABELS: Record<Palette, string> = { light: "Light", black: "Black", night: "Night" };
const STATUS_LABELS: Record<ConnectionStatus, string> = { live: "Live — synced with Desk", connecting: "Connecting to Desk…", offline: "Offline — local sample board" };

export function PaletteSwitcher({ palette, onPalette, status }: { palette: Palette; onPalette: (p: Palette) => void; status: ConnectionStatus }): ReactElement {
  return (
    <div className="palette-switcher" role="radiogroup" aria-label="Surface palette">
      {PALETTES.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={palette === p}
          className={`palette-dot palette-dot--${p}`}
          title={PALETTE_LABELS[p]}
          aria-label={PALETTE_LABELS[p]}
          onClick={() => onPalette(p)}
        />
      ))}
      <span className={`status-dot status-dot--${status}`} title={STATUS_LABELS[status]} role="status" aria-label={STATUS_LABELS[status]} />
    </div>
  );
}
