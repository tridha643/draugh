import { Option, Schema } from "effect";
import type { DiffLayout } from "../../domain/card-meta.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { loadOnce } from "./card-toolbar.ts";

const loadDiffStack = loadOnce(() => import("@pierre/diffs/ssr"));

type DiffStack = Awaited<ReturnType<typeof loadDiffStack>>;

const diffOptions = (layout: DiffLayout) =>
  ({
    preferredHighlighter: "highlights",
    theme: { light: "pierre-light", dark: "pierre-dark" },
    diffStyle: layout,
    overflow: "wrap",
    hunkSeparators: "line-info-basic",
  }) as const;

type DiffOptions = ReturnType<typeof diffOptions>;

const diffFile = (html: string): string =>
  `<diffs-container class="desk-diff__file"><template shadowrootmode="open">${html}</template></diffs-container>`;

const plainDiff = (patch: string): string => `<pre class="desk-text desk-diff__raw">${escapeHtml(patch)}</pre>`;

const DiffFile = Schema.Struct({
  filename: Schema.String,
  before: Schema.String,
  after: Schema.String,
  language: Schema.optionalKey(Schema.String),
});
type DiffFile = typeof DiffFile.Type;

const decodeDiffFiles = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ files: Schema.Array(DiffFile) })),
);

const fileContents = (file: DiffFile, contents: string) =>
  file.language === undefined
    ? { name: file.filename, contents }
    : { name: file.filename, contents, lang: file.language };

const beforeAfterHtml = (stack: DiffStack, file: DiffFile, options: DiffOptions): Promise<string> =>
  stack
    .preloadMultiFileDiff({
      oldFile: fileContents(file, file.before),
      newFile: fileContents(file, file.after),
      options,
    })
    .then((result) => result.prerenderedHTML);

const patchHtml = (stack: DiffStack, patch: string, options: DiffOptions): Promise<ReadonlyArray<string>> =>
  stack.preloadPatchFile({ patch, options }).then((files) => files.map((file) => file.prerenderedHTML));

const diffHtml = (stack: DiffStack, content: string, options: DiffOptions): Promise<ReadonlyArray<string>> =>
  Option.match(decodeDiffFiles(content), {
    onNone: () => patchHtml(stack, content, options),
    onSome: ({ files }) => Promise.all(files.map((file) => beforeAfterHtml(stack, file, options))),
  });

export const renderDiffCard = async (content: string, layout: DiffLayout = "unified"): Promise<string> => {
  const stack = await loadDiffStack();
  const files = await diffHtml(stack, content, diffOptions(layout)).catch(() => []);
  const body = files.length === 0 ? plainDiff(content) : files.map(diffFile).join("");
  return `<section class="desk-diff" data-layout="${layout}">${body}</section>`;
};
