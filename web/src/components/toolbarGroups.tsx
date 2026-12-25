import { FILL_STYLES } from "../../../src/domain/geo";
import { Icon } from "../primitives/icons";
import type { StructureAction } from "../engine/structure";
import type { ReactNode } from "react";
import type { AlignMode, DistributeAxis } from "../engine/alignSelection";
import type { RigStylePatch } from "../engine/inkStyle";
import type { FillStyle } from "../types";
import type { MarkTone } from "../../../src/domain/board-values";
import { NoteToneGroup } from "./NoteTones";
import { TOOLBAR_GLYPHS, ToolbarDeleteButton, ToolbarButton, ToolbarGlyph } from "./ToolbarButton";
import {
  type SelectionToolbarProps,
  DEFAULT_INK_COLOR,
  isEdgeMode,
  isNoteMode,
  type InkFacts,
  type ToolbarModel,
  type SectionHandlers,
} from "./selectionToolbarModel";
import { StyleGroup, RoutingGroup, ColorGroup, FontGroup } from "./strokeStyleGroups";

export const STROKE_WIDTHS: readonly { readonly label: string; readonly value: number }[] = [
  { label: "Thin", value: 2 },
  { label: "Medium", value: 4 },
  { label: "Bold", value: 7 },
];
export const OPACITIES: readonly number[] = [1, 0.6, 0.3];

const next = <T,>(list: readonly T[], current: T | undefined): T => list[(Math.max(-1, current === undefined ? -1 : list.indexOf(current)) + 1) % list.length]!;

const FILL_GLYPH: Record<FillStyle, string> = { none: TOOLBAR_GLYPHS.fillNone, hachure: TOOLBAR_GLYPHS.fillHachure, "cross-hatch": TOOLBAR_GLYPHS.fillCross, solid: TOOLBAR_GLYPHS.fillNone, semi: TOOLBAR_GLYPHS.fillNone, pattern: TOOLBAR_GLYPHS.fillCross, fill: TOOLBAR_GLYPHS.fillNone, "lined-fill": TOOLBAR_GLYPHS.fillHachure };

function edgeGroups(edge: NonNullable<SelectionToolbarProps["edge"]>, onLook: NonNullable<SelectionToolbarProps["onEdgeLook"]>, onDelete: (() => void) | undefined): ReactNode[] {
  const groups: ReactNode[] = [
    <StyleGroup key="style" allowFlow value={edge.style ?? "smooth"} onPick={(style) => onLook({ style })} />,
    <RoutingGroup key="routing" value={edge.routing ?? "curved"} onPick={(routing) => onLook({ routing })} />,
    <ColorGroup key="color" value={edge.color ?? DEFAULT_INK_COLOR} onPick={(c) => onLook({ color: c === DEFAULT_INK_COLOR ? undefined : c })} />,
  ];
  if (onDelete) {
    groups.push(
      <div key="actions" className="rig-tb__group" role="group" aria-label="Arrange">
        <ToolbarDeleteButton onClick={onDelete} />
      </div>,
    );
  }
  return groups;
}

function noteGroups(tone: MarkTone | undefined, onTone: (tone: MarkTone) => void, onResolve: (() => void) | undefined, onDelete: (() => void) | undefined): ReactNode[] {
  const groups: ReactNode[] = [<NoteToneGroup key="tone" value={tone} onPick={onTone} />];
  if (!onResolve && !onDelete) return groups;
  groups.push(
    <div key="actions" className="rig-tb__group" role="group" aria-label="Note">
      {onResolve && (
        <ToolbarButton label="Resolve" onClick={onResolve}>
          <ToolbarGlyph d={TOOLBAR_GLYPHS.resolve} />
        </ToolbarButton>
      )}
      {onDelete && <ToolbarDeleteButton onClick={onDelete} />}
    </div>,
  );
  return groups;
}

function specialGroups(p: SelectionToolbarProps): ReactNode[] | null {
  if (isEdgeMode(p)) return edgeGroups(p.edge, p.onEdgeLook, p.onDelete);
  if (isNoteMode(p)) return noteGroups(p.note.tone, p.onNoteTone, p.onResolve, p.onDelete);
  return null;
}

function extrasGroup(ink: InkFacts, onStyle: (patch: RigStylePatch) => void, optionsOpen: boolean, onToggleOptions: () => void): ReactNode {
  const { fill, opacity } = ink;
  const extras: ReactNode[] = [
    <ToolbarButton key="options" label="More styles" pressed={optionsOpen} onClick={onToggleOptions}>
      <ToolbarGlyph d="M3 5H9 M13 5H17 M3 10H5 M9 10H17 M3 15H11 M15 15H17 M10.9 3v4 M7 8v4 M13 13v4" />
    </ToolbarButton>
  ];
  if (ink.closed.length > 0) {
    extras.push(
      <ToolbarButton key="fill" label={`Fill: ${fill ?? "mixed"}`} onClick={() => onStyle({ fillStyle: next(FILL_STYLES, fill) })}>
        <ToolbarGlyph d={FILL_GLYPH[fill ?? "none"]} solid={fill === "solid" || fill === "fill" || fill === "semi"} />
      </ToolbarButton>,
    );
  }
  extras.push(
    <ToolbarButton key="opacity" label={`Opacity ${opacity === undefined ? "mixed" : `${Math.round(opacity * 100)}%`}`} onClick={() => onStyle({ opacity: next(OPACITIES, opacity) })}>
      <span className="rig-tb__mono">{opacity === undefined ? "–" : `${Math.round(opacity * 100)}%`}</span>
    </ToolbarButton>,
  );
  return (
    <div key="extras" className="rig-tb__group">
      {extras}
    </div>
  );
}

function styleGroups(ink: InkFacts, onStyle: (patch: RigStylePatch) => void, optionsOpen: boolean, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = [];
  if (ink.texts.length > 0) groups.push(<FontGroup key="font" value={ink.font} onPick={(fontFamily) => onStyle({ fontFamily })} />);
  groups.push(
    <ColorGroup key="color" value={ink.color} onPick={(c) => onStyle({ color: c })} />,
    <div key="width" className="rig-tb__group" role="group" aria-label="Stroke width">
      {STROKE_WIDTHS.map((sw, i) => (
        <ToolbarButton key={sw.label} label={`${sw.label} stroke`} pressed={ink.width === sw.value} onClick={() => onStyle({ strokeWidth: sw.value })}>
          <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M4.5 10 h11" stroke="currentColor" strokeWidth={1 + i * 1.25} strokeLinecap="round" />
          </svg>
        </ToolbarButton>
      ))}
    </div>,
    extrasGroup(ink, onStyle, optionsOpen, onToggleOptions),
  );
  return groups;
}

const ALIGN_BUTTONS: readonly [AlignMode, string, string][] = [
  ["left", "Align left", TOOLBAR_GLYPHS.alignLeft],
  ["centerX", "Align center horizontally", TOOLBAR_GLYPHS.alignCenterX],
  ["right", "Align right", TOOLBAR_GLYPHS.alignRight],
  ["top", "Align top", TOOLBAR_GLYPHS.alignTop],
  ["centerY", "Align center vertically", TOOLBAR_GLYPHS.alignCenterY],
  ["bottom", "Align bottom", TOOLBAR_GLYPHS.alignBottom],
];

function alignGroup(onAlign: (mode: AlignMode) => void, onDistribute: ((axis: DistributeAxis) => void) | undefined): ReactNode {
  return (
    <div key="align" className="rig-tb__group" role="group" aria-label="Align">
      {ALIGN_BUTTONS.map(([mode, label, d]) => (
        <ToolbarButton key={mode} label={label} onClick={() => onAlign(mode)}>
          <ToolbarGlyph d={d} />
        </ToolbarButton>
      ))}
      {onDistribute && (
        <>
          <ToolbarButton label="Distribute horizontally" onClick={() => onDistribute("horizontal")}>
            <ToolbarGlyph d={TOOLBAR_GLYPHS.distributeH} />
          </ToolbarButton>
          <ToolbarButton label="Distribute vertically" onClick={() => onDistribute("vertical")}>
            <ToolbarGlyph d={TOOLBAR_GLYPHS.distributeV} />
          </ToolbarButton>
        </>
      )}
    </div>
  );
}

function inkGroups({ ink, on, optionsOpen }: ToolbarModel, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = [];
  if (on.arrowStyle) groups.push(<StyleGroup key="arrow-style" allowFlow={ink.closed.length === 0} allowNone={ink.closed.length === ink.outlines.length} value={ink.arrowStyle} onPick={on.arrowStyle} />);
  if (on.routing) groups.push(<RoutingGroup key="routing" value={ink.routing} onPick={on.routing} />);
  if (on.style) groups.push(...styleGroups(ink, on.style, optionsOpen, onToggleOptions));
  if (on.align) groups.push(alignGroup(on.align, on.distribute));
  return groups;
}

const GROUP_TOGGLE = {
  group: { label: "Group", kbd: "⌘G", glyph: "M2 2h16v16H2z M5 5h4v4H5z M11 11h4v4h-4z" },
  ungroup: { label: "Ungroup", kbd: "⌘⇧G", glyph: "M3 3h6v6H3z M11 11h6v6h-6z" },
} as const;
const LOCK_GLYPH = { locked: "M4 9h12v8H4z M7 9V6a3 3 0 0 1 6 0", unlocked: "M4 9h12v8H4z M7 9V6a3 3 0 0 1 6 0v3" } as const;

function structureGroup({ locked, grouped, frame, clip }: SelectionToolbarProps, inkCount: number, onStructure: (action: StructureAction) => void): ReactNode {
  const groupAction = grouped ? "ungroup" : "group";
  const toggle = GROUP_TOGGLE[groupAction];
  return (
    <div key="structure" className="rig-tb__group" role="group" aria-label="Structure">
      {!locked && (inkCount > 1 || grouped) && (
        <ToolbarButton label={toggle.label} kbd={toggle.kbd} onClick={() => onStructure(groupAction)}>
          <ToolbarGlyph d={toggle.glyph} />
        </ToolbarButton>
      )}
      {!locked && frame && (
        <ToolbarButton label="Clip frame contents" pressed={clip} onClick={() => onStructure("clip")}>
          <ToolbarGlyph d="M2 5h13v13M5 2v13h13" />
        </ToolbarButton>
      )}
      <ToolbarButton label={locked ? "Unlock" : "Lock"} kbd="⌘⇧L" onClick={() => onStructure("lock")}>
        <ToolbarGlyph d={LOCK_GLYPH[locked ? "locked" : "unlocked"]} />
      </ToolbarButton>
    </div>
  );
}

function arrangeGroup({ reorder, duplicate, delete: onDelete }: SectionHandlers): ReactNode {
  if (!reorder && !duplicate && !onDelete) return null;
  return (
    <div key="actions" className="rig-tb__group" role="group" aria-label="Arrange">
      {reorder && (
        <>
          <ToolbarButton label="Send backward" kbd="[" onClick={() => reorder("backward")}>
            <ToolbarGlyph d={TOOLBAR_GLYPHS.backward} />
          </ToolbarButton>
          <ToolbarButton label="Bring forward" kbd="]" onClick={() => reorder("forward")}>
            <ToolbarGlyph d={TOOLBAR_GLYPHS.forward} />
          </ToolbarButton>
        </>
      )}
      {duplicate && (
        <ToolbarButton label="Duplicate" kbd="⌘D" onClick={duplicate}>
          <ToolbarGlyph d={TOOLBAR_GLYPHS.duplicate} />
        </ToolbarButton>
      )}
      {onDelete && <ToolbarDeleteButton onClick={onDelete} />}
    </div>
  );
}

export function controlGroups(p: SelectionToolbarProps, m: ToolbarModel, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = specialGroups(p) ?? [];
  if (p.onOpen) groups.push(
    <div key="open" className="rig-tb__group rig-tb__group--touch">
      <ToolbarButton label="Open card" onClick={p.onOpen}><span className="rig-tb__open"><Icon name="expand" size={18} />Open</span></ToolbarButton>
    </div>,
  );
  if (p.onAsk) groups.push(
    <div key="ask" className="rig-tb__group">
      <ToolbarButton label="Ask about selection" onClick={p.onAsk}><Icon name="ask" size={20} /></ToolbarButton>
    </div>,
  );
  if (p.onExportPdf) groups.push(
    <div key="pdf" className="rig-tb__group">
      <ToolbarButton label="Export Cards as PDF" onClick={p.onExportPdf}>
        <span className="rig-tb__open"><ToolbarGlyph d="M10 2v10m-4-4 4 4 4-4M3 12v4h14v-4" />PDF</span>
      </ToolbarButton>
    </div>,
  );
  if (m.plain) groups.push(...inkGroups(m, onToggleOptions));
  if (p.onStructure) groups.push(structureGroup(p, m.ink.count, p.onStructure));
  const actions = m.plain ? arrangeGroup(m.on) : null;
  if (actions) groups.push(actions);
  return groups;
}
