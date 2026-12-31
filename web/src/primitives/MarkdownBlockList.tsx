import { useState } from "react";
import type { MarkdownBlock } from "../../../src/domain/markdown-blocks";
import { MarkdownPreview } from "./MarkdownPreview";

export function markdownGap(list: HTMLElement, clientY: number) {
  const rows = list.querySelectorAll(".md-row");
  for (const [index, row] of rows.entries()) {
    const box = row.getBoundingClientRect();
    if (clientY < box.top + box.height / 2) return index;
  }
  return rows.length;
}

interface ListProps {
  id: string;
  list: React.RefObject<HTMLDivElement | null>;
  input: React.RefObject<HTMLTextAreaElement | null>;
  blocks: readonly MarkdownBlock[];
  active: number | null;
  disabled: boolean;
  edit: (index: number) => void;
  change: (text: string) => void;
  move: (from: number, to: number) => void;
  insert: (gap: number, pending: Promise<string>) => void;
  add: () => void;
}

export function MarkdownBlockList({ id, list, input, blocks, active, disabled, edit, change, move, insert, add }: ListProps) {
  const [gap, setGap] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const at = (y: number) => markdownGap(list.current!, y);
  const reset = () => { setDrag(null); setGap(null); };
  return (
    <div className="md-blocks" data-editor-id={id} ref={list} inert={disabled}
      onDragOver={(e) => { e.stopPropagation(); e.preventDefault(); setGap(at(e.clientY)); }}
      onDragLeave={reset}
      onDrop={(e) => {
        e.stopPropagation();
        e.preventDefault();
        reset();
        const file = e.dataTransfer.files[0];
        const text = file && /\.(md|markdown|txt)$/i.test(file.name) ? file.text() : Promise.resolve(e.dataTransfer.getData("text/plain"));
        insert(at(e.clientY), text);
      }}>
      {blocks.map((block, i) => (
        <div className="md-row" key={i} data-gap={gap === i || undefined} data-moving={drag === i || undefined}>
          <button className="md-grip" aria-label={`Move block ${i + 1}`} title="Drag to move, or use ↑ and ↓"
            onKeyDown={(e) => {
              if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
              e.preventDefault();
              const next = i + (e.key === "ArrowUp" ? -1 : 1);
              if (next < 0 || next >= blocks.length) return;
              move(i, next);
              list.current!.querySelectorAll<HTMLButtonElement>(".md-grip")[next]?.focus();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag(i);
            }}
            onPointerMove={(e) => {
              if (drag !== i) return;
              const el = list.current!;
              const box = el.getBoundingClientRect();
              if (e.clientY < box.top + 24) el.scrollTop -= 14;
              if (e.clientY > box.bottom - 24) el.scrollTop += 14;
              setGap(at(e.clientY));
            }}
            onPointerCancel={reset}
            onPointerUp={(e) => {
              if (drag === i) {
                const gap = at(e.clientY);
                move(i, gap > i ? gap - 1 : gap);
              }
              reset();
            }} />
          {active === i ? (
            <textarea ref={input} autoFocus aria-label={`Markdown block ${i + 1}`} value={block.text}
              onChange={(e) => change(e.target.value)} />
          ) : <MarkdownPreview text={block.text} index={i} onEdit={edit} />}
        </div>
      ))}
      <button className="md-add" data-gap={gap === blocks.length || undefined} onClick={add}>+ Add block</button>
    </div>
  );
}
