import type { RichTextRun } from "../types";
import { isObj, type Loose } from "./loose";
import { isFiniteNumber } from "./server-sync/wireFields";
import { looseObjects, looseString } from "./tldrImportFields";

const TEXT_FLAGS: ReadonlySet<unknown> = new Set(["bold", "italic", "strike", "underline", "code"]);
const LIST_TYPES: ReadonlySet<unknown> = new Set(["bulletList", "orderedList", "taskList"]);
const BLOCK_TYPES: ReadonlySet<unknown> = new Set(["paragraph", "heading", "codeBlock", ...LIST_TYPES]);

function flaggedRun(text: string, marks: Loose[], warnings: Set<string>): RichTextRun {
  const flags: Loose = {};
  for (const { type } of marks) {
    if (TEXT_FLAGS.has(type)) flags[looseString(type)] = true;
    else warnings.add("Some text formatting was simplified");
  }
  return { text, ...flags };
}

function listMarker({ type, attrs }: Loose, item: Loose, index: number): string {
  if (type === "orderedList") {
    const start = isObj(attrs) && isFiniteNumber(attrs.start) ? attrs.start : 1;
    return `${start + index}. `;
  }
  if (type !== "taskList") return "• ";
  return isObj(item.attrs) && item.attrs.checked === true ? "☑ " : "☐ ";
}

export function readText(doc: unknown, warnings: Set<string>): RichTextRun[] {
  const runs: RichTextRun[] = [];
  const append = (run: RichTextRun) => {
    const last = runs.at(-1);
    if (last && Object.keys(last).length === 1 && Object.keys(run).length === 1)
      runs[runs.length - 1] = { text: last.text + run.text };
    else runs.push(run);
  };
  function visit(node: Loose, depth: number, indent = "") {
    if (depth > 32) throw Error("Text is nested too deeply");
    if (node.type === "hardBreak") append({ text: "\n" });
    const text = looseString(node.text);
    if (text) append(flaggedRun(text, looseObjects(node.marks), warnings));
    const isList = LIST_TYPES.has(node.type);
    looseObjects(node.content).forEach((child, i) => {
      if (i && (isList || BLOCK_TYPES.has(child.type))) append({ text: "\n" + indent });
      if (isList) append({ text: listMarker(node, child, i) });
      visit(child, depth + 1, isList ? indent + "  " : indent);
    });
  }
  if (isObj(doc)) visit(doc, 0);
  if (runs.length > 256) {
    warnings.add("Some text formatting was simplified");
    return [{ text: runs.map((r) => r.text).join("") }];
  }
  return runs;
}
