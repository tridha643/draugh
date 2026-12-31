import { useEffect, useRef, useState } from "react";
import type { DomJournal } from "../engine/gesture";
import { blockReader, joinMarkdown, moveBlock } from "../../../src/domain/markdown-blocks";
import { GFM, parser } from "@lezer/markdown";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";
import { currentCardScrollTop } from "./liveCardFrames";
import { MarkdownBlockList, markdownGap } from "./MarkdownBlockList";
import { markdownEditors } from "./markdownDrop";

const parseDraft = blockReader(parser.configure(GFM));

function showDrop(el: HTMLElement, gap: number, preview: DomJournal) {
  const indicator = el.children[gap];
  const last = el.querySelector('[data-md-drop="yes"]');
  if (last && last !== indicator) preview.attr(last, "data-md-drop", "no");
  if (indicator) preview.attr(indicator, "data-md-drop", "yes");
}

function overList(list: HTMLElement, { clientX, clientY }: React.PointerEvent) {
  const box = list.getBoundingClientRect();
  return clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
}

interface EditorProps {
  card: Card;
  currentRev: number;
  client: DeskClient;
  onApplied: () => void;
  onClose: () => void;
}

type Source = NonNullable<Awaited<ReturnType<DeskClient["readCardText"]>>>;

export default function MarkdownEditor(props: EditorProps) {
  const { card, client, onClose } = props;
  const [source, setSource] = useState<Source | null>();
  useEffect(() => {
    let active = true;
    void client.readCardText(card).then((result) => { if (active) setSource(result); });
    return () => { active = false; };
  }, [client, card]);
  return (
    <section className="md-editor" aria-label="Edit Markdown" onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()} onPaste={(e) => e.stopPropagation()} onCopy={(e) => e.stopPropagation()}>
      {source ? <Draft {...props} source={source} /> : (
        <header><span role="status">{source === null ? "Couldn’t load this revision." : "Loading Markdown…"}</span>
          <button onClick={onClose}>Close</button></header>
      )}
    </section>
  );
}

function Draft({ card, currentRev, source, client, onApplied, onClose }: EditorProps & { source: Source }) {
  const [blocks, setBlocks] = useState(() => parseDraft(source.content));
  const [active, setActive] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stale = currentRev !== source.version.rev;
  const content = joinMarkdown(source.content, blocks);
  const canSave = !busy && !stale && !!content.trim() && content !== source.content;

  useEffect(() => { list.current!.scrollTop = currentCardScrollTop(card.id); }, [card.id]);
  useEffect(() => {
    const el = list.current!;
    if (busy || stale) return;
    markdownEditors.set(el, (event, item, preview) => {
      const gap = item && overList(el, event) ? markdownGap(el, event.clientY) : -1;
      if (preview) {
        showDrop(el, gap, preview);
        return false;
      }
      if (!item || gap < 0) return false;
      void insert(gap, typeof item === "string" ? Promise.resolve(item) : client.cardMarkdown(item));
      return true;
    });
    return () => { markdownEditors.delete(el); };
  }, [busy, stale, client]);

  async function insert(gap: number, pending: Promise<string>) {
    setBusy(true);
    setError("");
    try {
      const added = parseDraft(await pending).map(({ text }) => ({ text }));
      if (!added.length) throw new Error();
      setActive(null);
      setBlocks((prev) => prev.toSpliced(gap, 0, ...added));
    } catch {
      setError("Couldn’t insert this item.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!canSave) return;
    setBusy(true);
    const saved = await client.writeCardText({ ...source.version, kind: "md", oldText: source.content, newText: content });
    onApplied();
    if (saved) return onClose();
    setError("Couldn’t save. Check the latest revision or retry.");
    setBusy(false);
  }

  function change(text: string) {
    setBlocks(blocks.map((block, index) => index === active ? { ...block, text } : block));
  }

  function preview() {
    setActive(null);
    if (active === null) return;
    const text = blocks[active]!.text;
    const parts = parseDraft(text);
    if (parts.length !== 1) setBlocks(blocks.toSpliced(active, 1, ...parts.map(({ text }) => ({ text }))));
  }

  function format(marker: string, end = marker) {
    const field = input.current!;
    const { selectionStart: from, selectionEnd: to, value } = field;
    change(value.slice(0, from) + marker + value.slice(from, to) + end + value.slice(to));
    field.focus();
    requestAnimationFrame(() => field.setSelectionRange(from + marker.length, to + marker.length));
  }

  return (
    <div className="md-draft" onKeyDown={(event) => {
      if (event.key === "Escape") preview();
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void save();
    }}>
      <header>
        {active === null ? <span>Drop a card or text between blocks</span> : (
          <div className="md-formats" inert={busy}>
            <button title="Bold" onClick={() => format("**")}><strong>B</strong></button>
            <button title="Italic" onClick={() => format("*")}><i>I</i></button>
            <button title="Strikethrough" onClick={() => format("~~")}><s>S</s></button>
            <button title="Inline code" onClick={() => format("`")}>{"<>"}</button>
            <button title="Link" onClick={() => format("[", "](https://)")}>Link</button>
            <button title="Math" onClick={() => format("$")}>∑</button>
            <button onClick={preview}>Preview</button>
            <button title="Delete block" aria-label="Delete block" onClick={() => {
              setBlocks(blocks.toSpliced(active, 1));
              setActive(null);
            }}>×</button>
          </div>
        )}
        <button disabled={busy} onClick={onClose}>Cancel</button>
        <button className="md-save" disabled={!canSave} onClick={save}>Save</button>
      </header>
      {(stale || error) && <div role="alert">{stale ? "Newer revision available. Copy your edits before closing." : error}</div>}
      <MarkdownBlockList {...{ list, input, blocks, active, change, insert }} id={card.id} disabled={busy}
        edit={setActive} move={(from, gap) => { setActive(null); setBlocks(moveBlock(blocks, from, gap)); }}
        add={() => { setActive(blocks.length); setBlocks([...blocks, { text: "" }]); }} />
    </div>
  );
}
