interface BlockNode {
  readonly from: number;
  readonly to: number;
  readonly nextSibling: BlockNode | null;
}

interface MarkdownParser {
  parse(source: string): { topNode: { firstChild: BlockNode | null } };
}

function trailingLines(source: string) {
  const last = source.trimEnd().length;
  const firstBreak = source.indexOf("\n", last);
  if (firstBreak < 0) return "";
  return source.slice(source[firstBreak - 1] === "\r" ? firstBreak - 1 : firstBreak);
}

export interface MarkdownBlock {
  readonly text: string;
  readonly original?: { index: number; before: string; text: string };
}

export const blockReader =
  (markdown: MarkdownParser) =>
  (source: string): MarkdownBlock[] => {
    const blocks: MarkdownBlock[] = [];
    let end = 0;
    const body = source.slice(0, source.length - trailingLines(source).length);
    for (let node = markdown.parse(body).topNode.firstChild; node; node = node.nextSibling) {
      const start = source.lastIndexOf("\n", node.from - 1) + 1;
      const before = source.slice(end, start);
      end = source[node.to - 1] === "\r" ? node.to - 1 : node.to;
      const text = source.slice(start, end);
      blocks.push({ text, original: { index: blocks.length, before, text } });
    }
    return blocks;
  };

function unchanged(a: MarkdownBlock, b: MarkdownBlock) {
  return a.text === a.original?.text && b.text === b.original?.text;
}

function separator(previous: MarkdownBlock | undefined, block: MarkdownBlock, newline: string) {
  const { original } = block;
  if (!previous) return original?.index === 0 ? original.before : "";
  if (previous.original && original?.index === previous.original.index + 1) {
    if (original.before.includes(newline + newline) || unchanged(previous, block)) return original.before;
  }
  return newline + newline;
}

export function joinMarkdown(source: string, blocks: readonly MarkdownBlock[]): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let previous: MarkdownBlock | undefined;
  const parts = [];
  for (const block of blocks) {
    if (!block.text.trim()) continue;
    const text = block.original?.text === block.text ? block.text : block.text.replace(/\r?\n/g, newline);
    parts.push(separator(previous, block, newline), text);
    previous = block;
  }
  return parts.join("") + trailingLines(source);
}

export function moveBlock(blocks: readonly MarkdownBlock[], from: number, gap: number): MarkdownBlock[] {
  const next = [...blocks];
  const [block] = next.splice(from, 1);
  if (block) next.splice(gap > from ? gap - 1 : gap, 0, block);
  return next;
}
