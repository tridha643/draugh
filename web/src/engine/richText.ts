import type { RichTextRun } from "../types";

/** The text styles one run of rich text can carry. */
export const richTextMarks = ["bold", "italic", "underline", "strike", "code"] as const;

/** Split only at the selection boundaries. A collapsed selection formats the entire label. */
export function toggleFormat(runs: readonly RichTextRun[], mark: (typeof richTextMarks)[number], from: number, to: number) {
  let offset = 0;
  const pieces = runs.flatMap((run) => {
    const start = offset;
    offset += run.text.length;
    const cuts = [0, from - start, to - start, run.text.length].filter((n) => n >= 0 && n <= run.text.length);
    return cuts.slice(1).flatMap((end, i) => {
      const begin = cuts[i]!;
      if (begin === end) return [];
      return [
        {
          run: { ...run, text: run.text.slice(begin, end) },
          selected: from === to || (start + begin >= from && start + end <= to),
        },
      ];
    });
  });
  const enabled = pieces.some((p) => p.selected && !p.run[mark]);
  return pieces.map(({ run, selected }) => (selected ? { ...run, [mark]: enabled } : run));
}

/** Preserve formatting outside a replaced range. Insertions inherit the preceding character's style. */
export function editRuns(runs: readonly RichTextRun[] | undefined, text: string) {
  if (!runs?.length || !text) return undefined;
  const before = runs.map((run) => run.text).join("");
  let start = 0,
    end = before.length,
    nextEnd = text.length;
  while (start < before.length && before[start] === text[start]) start++;
  while (end > start && nextEnd > start && before[end - 1] === text[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  let offset = 0;
  return runs.flatMap((run, index) => {
    const left = offset;
    offset += run.text.length;
    const prefix = run.text.slice(0, Math.max(0, start - left));
    const suffix = run.text.slice(Math.max(0, end - left));
    const insert = (index === 0 || start > left) && start <= offset ? text.slice(start, nextEnd) : "";
    const value = prefix + insert + suffix;
    return value ? [{ ...run, text: value }] : [];
  });
}
