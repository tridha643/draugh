/** Text cards Draugh renders itself in `/s/:id`: GFM Markdown (`@pierre/words`) and unified diffs (`@pierre/diffs`). */
export type DocKind = "md" | "diff";

const DIFF_GIT_RE = /^diff --git /m;
const DIFF_FILES_RE = /^--- \S.*\n\+\+\+ \S/m;
const HUNK_RE = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m;

/** A unified or git diff: a `diff --git` header, or `---` / `+++` file lines with at least one hunk. */
export function looksLikeDiff(text: string): boolean {
  return DIFF_GIT_RE.test(text) || (DIFF_FILES_RE.test(text) && HUNK_RE.test(text));
}

const HEADING_RE = /^#{1,6}\s+\S/m;
const FENCE_RE = /^(?:```|~~~)[^\n]*\n[\s\S]*?\n(?:```|~~~)\s*$/m;
const TABLE_RE = /^\|?.*\|.*\n\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/m;
const LIST_LINE_RE = /^\s{0,3}(?:[-*+]|\d+[.)])\s+\S/;
const QUOTE_LINE_RE = /^\s{0,3}>\s?\S/;
const LINK_RE = /\[[^\]\n]+\]\((?:https?:\/\/|\/)[^)\s]+\)/;
const EMPHASIS_RE = /\*\*[^*\n]+\*\*|`[^`\n]+`/;

const countLines = (lines: readonly string[], re: RegExp): number => lines.filter((line) => re.test(line)).length;

/**
 * Pasted text with clear Markdown structure: a heading, a fenced block, or a GFM table each decide it alone;
 * otherwise it needs two list lines, or a quote or inline link / emphasis spread over more than one line.
 */
export function looksLikeMarkdown(text: string): boolean {
  const t = text.trim();
  if (!t.includes("\n") && !HEADING_RE.test(t)) return false;
  if (HEADING_RE.test(t) || FENCE_RE.test(t) || TABLE_RE.test(t)) return true;
  const lines = t.split("\n");
  const lists = countLines(lines, LIST_LINE_RE);
  const quotes = countLines(lines, QUOTE_LINE_RE);
  return lists >= 2 || (quotes >= 1 && lines.length >= 2) || (lines.length >= 2 && (LINK_RE.test(t) || EMPHASIS_RE.test(t)));
}

const H1_RE = /^#\s+(.+?)\s*#*\s*$/m;
const ANY_HEADING_RE = /^#{1,6}\s+(.+?)\s*#*\s*$/m;
const DIFF_PATH_RE = /^\+\+\+ (?:b\/)?(\S+)/m;
const MAX_TITLE = 80;

/** Card title: the first `# Heading` (any level as a fallback) for Markdown, the first changed path for a diff. */
export function docTitle(kind: DocKind, text: string, fallback: string): string {
  const match = kind === "md" ? (H1_RE.exec(text) ?? ANY_HEADING_RE.exec(text)) : DIFF_PATH_RE.exec(text);
  const title = (match?.[1] ?? "").replace(/[*_`]/g, "").trim();
  return (title || fallback).slice(0, MAX_TITLE);
}

/** Which text card a dropped file becomes, by extension; `null` for anything else. */
export function docFileKind(name: string): DocKind | null {
  const ext = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "diff" || ext === "patch") return "diff";
  return null;
}

/** What `⌘V` text becomes after the image, X link, and HTML checks: a diff first (its `-` lines read as lists), then Markdown. */
export function pastedDocKind(text: string): DocKind | null {
  if (looksLikeDiff(text)) return "diff";
  return looksLikeMarkdown(text) ? "md" : null;
}

/** `md-<8 base36>` / `diff-<8 base36>`, valid as a Draugh card id. */
export const docCardId = (kind: DocKind, rand: () => number = Math.random): string =>
  `${kind}-${Array.from({ length: 8 }, () => Math.floor(rand() * 36).toString(36)).join("")}`;

/** Only claim a whole diagram. Keep unsupported syntax intact in a rendered card. */
export function pastedMermaid(text: string): string | null {
  const trimmed = text.trim();
  const fence = /^(```|~~~)mermaid[ \t]*\r?\n([\s\S]+?)\r?\n\1$/i.exec(trimmed);
  if (fence) return /^(?:```|~~~)/m.test(fence[2]!) ? null : fence[2]!.trim() || null;
  const header = /^(?:(?:graph|flowchart)(?:[ \t]+(?:TD|TB|LR|RL|BT))?|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|mindmap|timeline|gitGraph|quadrantChart|requirementDiagram|pie(?: showData)?)[ \t]*(?:;|\r?\n)/i;
  return header.test(trimmed) ? trimmed : null;
}
