import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import { Icon } from "./icons";
import { cardPngUrl } from "../engine/boardSync";
import type { Card } from "../types";
import { normalizeEmbedUrl } from "../engine/generate";
import { parseDiagram, parseMermaid, type DiagramGraph } from "../engine/mermaid";
import { parseXUrl } from "../engine/xUrl";
import { useOriginToward } from "./motion";

export type DialogMode = "moodboard" | "mermaid" | "text-to-diagram" | "embed";

type PeleRenderer = (source: string) => string | null;
let peleRenderer: PeleRenderer | null = null;
let pelePromise: Promise<PeleRenderer> | null = null;

/** Loads Pele on demand only when Mermaid conversion is actually invoked, keeping Embed and Text-to-diagram lightweight. */
function loadPeleRenderer(): Promise<PeleRenderer> {
  if (peleRenderer) return Promise.resolve(peleRenderer);
  pelePromise ??= import("../engine/peleMermaid").then((m) => {
    peleRenderer = m.renderMermaidSvg;
    return m.renderMermaidSvg;
  });
  return pelePromise;
}

interface GenerateDialogProps {
  readonly mode: DialogMode;
  readonly onClose: () => void;
  readonly onPlace: (graph: DiagramGraph) => void;
  /** Mermaid source → a live Markdown card whose ```` ```mermaid ```` fence the sandbox renders with Pele. */
  readonly onMermaidCard: (source: string) => void;
  readonly onSend: (prompt: string) => void;
  readonly references: readonly Card[];
  readonly onMoodboard: (cards: readonly Card[], focus: string) => void;
  readonly onEmbed: (url: string) => void;
}

const TITLES: Record<DialogMode, string> = { moodboard: "Moodboard", mermaid: "Mermaid", "text-to-diagram": "Text to diagram", embed: "Web Embed" };

const PLACEHOLDERS: Record<DialogMode, string> = {
  moodboard: "What should the agent focus on? (optional)",
  mermaid: "flowchart TD\n  A[Sketch] --> B{Ready?}\n  B -->|yes| C((Ship))\n  B -- no --> A",
  "text-to-diagram": "Describe a diagram for your agent, or type A -> B -> C to place it now",
  embed: "https://…",
};

const IDLE_PRIMARY: Record<DialogMode, string> = { moodboard: "Send to agent", mermaid: "Insert card", "text-to-diagram": "Send to agent", embed: "Embed" };

const describe = (g: DiagramGraph | null): string =>
  g ? `${g.nodes.length} node${g.nodes.length === 1 ? "" : "s"} · ${g.edges.length} edge${g.edges.length === 1 ? "" : "s"}` : "";

function embedStatus(text: string): string {
  if (!text.trim()) return "Paste a link";
  if (parseXUrl(text)) return "X post → native card";
  const url = normalizeEmbedUrl(text);
  return url ? new URL(url).hostname : "Not a link";
}

interface Plan {
  readonly status: string;
  readonly primary: { readonly label: string; readonly run: () => void } | null;
  readonly secondary: { readonly label: string; readonly run: () => void } | null;
}

/** `preview` is the Pele SVG for `text` (null when it does not render), computed once per edit by the caller. */
function planFor(mode: DialogMode, text: string, preview: string | null, loadingPele: boolean, p: GenerateDialogProps): Plan {
  const trimmed = text.trim();
  if (mode === "moodboard") {
    const count = p.references.length;
    return {
      status: count ? `${count} reference${count === 1 ? "" : "s"}` : "No references",
      primary: count ? { label: "Send to agent", run: () => p.onMoodboard(p.references, trimmed) } : null,
      secondary: null,
    };
  }
  if (mode === "embed") {
    const ok = parseXUrl(trimmed) !== null || normalizeEmbedUrl(trimmed) !== null;
    return { status: embedStatus(text), primary: ok ? { label: "Embed", run: () => p.onEmbed(trimmed) } : null, secondary: null };
  }
  if (mode === "mermaid") return mermaidPlan(text, preview, loadingPele, p);
  const g = parseDiagram(text);
  const send = trimmed ? { label: "Send to agent", run: () => p.onSend(trimmed) } : null;
  if (g) return { status: `Instant · ${describe(g)}`, primary: { label: "Place on canvas", run: () => p.onPlace(g) }, secondary: send };
  return { status: trimmed ? "Your agent builds it" : "Prompt or arrow shorthand", primary: send, secondary: null };
}

/** Any diagram Pele renders becomes a card; a flowchart can also be placed as an editable hand-drawn sketch. */
function mermaidPlan(text: string, preview: string | null, loadingPele: boolean, p: GenerateDialogProps): Plan {
  const trimmed = text.trim();
  const g = parseMermaid(text);
  const sketch = g ? { label: "Sketch", run: () => p.onPlace(g) } : null;
  if (preview === null) {
    if (trimmed && loadingPele) return { status: "Loading Mermaid renderer…", primary: null, secondary: sketch };
    return { status: trimmed ? "Not a diagram yet" : "Any Mermaid diagram", primary: null, secondary: null };
  }
  return { status: g ? describe(g) : "Rendered with Pele", primary: { label: "Insert card", run: () => p.onMermaidCard(trimmed) }, secondary: sketch };
}

/** Compact origin-aware dialog above the dock for Mermaid, Text to diagram and Web Embed. ⌘↵ runs the primary action. */
export const GenerateDialog = memo(function GenerateDialog(props: GenerateDialogProps): ReactElement {
  const { mode, onClose } = props;
  const [text, setText] = useState("");
  const fieldRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => fieldRef.current?.focus(), []);
  // Escape anywhere or a press outside the dialog dismisses it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: PointerEvent): void => {
      if (!(e.target instanceof Node) || !rootRef.current?.contains(e.target)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose]);
  const [renderSvg, setRenderSvg] = useState<PeleRenderer | null>(() => peleRenderer);
  const wantsMermaid = mode === "mermaid" && text.trim().length > 0;
  useEffect(() => {
    if (!wantsMermaid || renderSvg !== null) return;
    let alive = true;
    void loadPeleRenderer().then((fn) => {
      if (alive) setRenderSvg(() => fn);
    });
    return () => {
      alive = false;
    };
  }, [wantsMermaid, renderSvg]);
  const loadingPele = wantsMermaid && renderSvg === null;
  const preview = useMemo(() => (wantsMermaid && renderSvg ? renderSvg(text) : null), [wantsMermaid, renderSvg, text]);
  const plan = useMemo(() => planFor(mode, text, preview, loadingPele, props), [mode, text, preview, loadingPele, props]);

  const run = (action: Plan["primary"]): void => {
    if (!action) return;
    action.run();
    onClose();
  };

  // Out of its pinned dock button when it has one, else out of ⋮.
  useOriginToward(rootRef, `[data-pinned-action="${mode}"], [data-overflow-toggle]`, true);

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    e.stopPropagation();
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey || mode === "embed")) {
      e.preventDefault();
      run(plan.primary);
    }
  };

  return (
    <div ref={rootRef} className="gen-dialog" role="dialog" aria-label={TITLES[mode]} data-mode={mode} onPointerDown={(e) => e.stopPropagation()}>
      <div className="gen-dialog__head">
        <span className="gen-dialog__title">{mode === "moodboard" && <Icon name="moodboard" size={18} />}{TITLES[mode]}</span>
        <button type="button" className="gen-dialog__close" aria-label="Close" onClick={onClose}>
          Esc
        </button>
      </div>
      {mode === "moodboard" && (
        <>
          <p className="moodboard-intro">
            {props.references.length
              ? "Ask your agent for a style guide with colors, type, spacing and a sample component."
              : "Select cards or a frame to use as visual references."}
          </p>
          <div className="moodboard-refs">
            {props.references.map((card) => (
              <figure key={card.id} title={card.title}>
                <div>
                  <Icon name="image" size={22} />
                  <img src={card.image?.url ?? cardPngUrl(card)} alt="" loading="lazy" referrerPolicy="no-referrer"
                    onError={(event) => { event.currentTarget.hidden = true; }} />
                </div>
                <figcaption>{card.title}</figcaption>
              </figure>
            ))}
          </div>
        </>
      )}
      {mode === "embed" ? (
        <input ref={fieldRef} className="gen-dialog__field gen-dialog__field--line" value={text} placeholder={PLACEHOLDERS[mode]} spellCheck={false} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
      ) : (
        <textarea ref={fieldRef} className="gen-dialog__field" rows={mode === "moodboard" ? 2 : 6} value={text} placeholder={PLACEHOLDERS[mode]} spellCheck={false} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
      )}
      {preview && <div className="gen-dialog__preview" data-pele-preview="" dangerouslySetInnerHTML={{ __html: preview }} />}
      <div className="gen-dialog__foot">
        <span className="gen-dialog__status" role="status">
          {plan.status}
        </span>
        {plan.secondary && (
          <button type="button" className="gen-btn gen-btn--ghost" onClick={() => run(plan.secondary)}>
            {plan.secondary.label}
          </button>
        )}
        <button type="button" className="gen-btn gen-btn--primary" disabled={!plan.primary} onClick={() => run(plan.primary)}>
          {mode === "moodboard" && <Icon name="send" size={16} />}
          {plan.primary?.label ?? IDLE_PRIMARY[mode]}
        </button>
      </div>
    </div>
  );
});
