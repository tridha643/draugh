import { GFM, parser } from "@lezer/markdown";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { renderSandboxDocument } from "../src/adapters/http/sandbox-document.ts";
import { parseCardId, parseInstanceId, parseMarkId, type CardId } from "../src/domain/board-ids.ts";
import { PALETTES } from "../src/domain/board-values.ts";
import type { AgentPrimitive, CanvasFrame, CanvasShape } from "../src/domain/canvas-shapes.ts";
import {
  cardPropsIn,
  fitsControl,
  instanceContent,
  MAX_CONTROLS,
  parseCardProps,
  parseInstance,
  resolveValues,
  scriptJson,
  updateProps,
  type CardProps,
  type Control,
  type PropValues,
} from "../src/domain/card-props.ts";
import type { Bounds, Size } from "../src/domain/geo.ts";
import { blockReader, joinMarkdown, moveBlock } from "../src/domain/markdown-blocks.ts";
import {
  autoCardOrigin,
  childOrigin,
  grownBounds,
  placeBeside,
  SIDES,
  unionBounds,
  type Scene,
  type Side,
} from "../src/domain/placement.ts";
import {
  BOARD_FIELDS,
  CARD_DETAIL_FIELDS,
  decodeFeedCursor,
  decodeIndexCursor,
  decodeMarkCursor,
  encodeFeedCursor,
  encodeIndexCursor,
  encodeMarkCursor,
  FEED_ITEM_FIELDS,
  MARK_SUMMARY_FIELDS,
  parseFieldMask,
  pickEntries,
  TRACE_STEP_FIELDS,
  WORKSPACE_FIELDS,
} from "../src/domain/projection.ts";
import { parseBoardId } from "../src/domain/workspace.ts";

const SEED = 0xd4a6_6801;

const readBlocks = blockReader(parser.configure(GFM));

const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const normalizeZero = (n: number): number => (Object.is(n, -0) ? 0 : n);

const propKeyArb = fc
  .stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/)
  .filter((key) => key !== "constructor" && key !== "prototype");

const shortTextArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 40 }),
  fc.constantFrom(
    "</script>",
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "a & b < c > d \"e\" 'f'",
    "unicode-日本語-🚀",
    "line1\nline2",
  ),
);

const finiteNumberArb = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }).map(normalizeZero);

const propValueArb = fc.oneof(fc.boolean(), finiteNumberArb, shortTextArb);

const propValuesArb: fc.Arbitrary<PropValues> = fc
  .uniqueArray(fc.tuple(propKeyArb, propValueArb), {
    maxLength: 12,
    selector: ([key]) => key,
  })
  .map((entries) => Object.fromEntries(entries));

const hexColorArb = fc.stringMatching(/^#[0-9a-fA-F]{6}$/);

const controlForKey = (
  key: string,
): fc.Arbitrary<{ readonly control: Control; readonly alt: boolean | number | string }> =>
  fc.oneof(
    fc
      .record({
        label: shortTextArb,
        def: fc.boolean(),
        alt: fc.boolean(),
      })
      .map(({ label, def, alt }) => ({
        control: { key, label, type: "toggle" as const, default: def },
        alt,
      })),
    fc
      .record({
        label: shortTextArb,
        def: hexColorArb,
        alt: hexColorArb,
      })
      .map(({ label, def, alt }) => ({
        control: { key, label, type: "color" as const, default: def },
        alt,
      })),
    fc
      .record({
        label: shortTextArb,
        options: fc.uniqueArray(shortTextArb, { minLength: 1, maxLength: 6 }),
      })
      .chain(({ label, options }) =>
        fc
          .tuple(fc.integer({ min: 0, max: options.length - 1 }), fc.integer({ min: 0, max: options.length - 1 }))
          .map(([defIdx, altIdx]) => ({
            control: { key, label, type: "select" as const, options, default: options[defIdx]! },
            alt: options[altIdx]!,
          })),
      ),
    fc
      .record({
        label: shortTextArb,
        min: fc.integer({ min: -500, max: 500 }),
        step: fc.constantFrom(1, 2, 5, 0.5, 0.25),
        steps: fc.integer({ min: 1, max: 20 }),
      })
      .chain(({ label, min, step, steps }) =>
        fc.tuple(fc.integer({ min: 0, max: steps }), fc.integer({ min: 0, max: steps })).map(([defStep, altStep]) => ({
          control: {
            key,
            label,
            type: "range" as const,
            min,
            max: min + step * steps,
            step,
            default: normalizeZero(min + step * defStep),
          },
          alt: normalizeZero(min + step * altStep),
        })),
      ),
  );

const controlsWithEditsArb = fc
  .uniqueArray(propKeyArb, { minLength: 1, maxLength: 8 })
  .chain((keys) => fc.tuple(...keys.map(controlForKey)))
  .map((items) => ({
    controls: items.map((item) => item.control),
    initial: Object.fromEntries(items.map((item) => [item.control.key, item.control.default])),
    edited: Object.fromEntries(items.map((item) => [item.control.key, item.alt])),
  }));

const safeHtmlChunkArb = fc
  .oneof(
    fc.constantFrom(
      "",
      "<div>hello</div>",
      "<p>Body &amp; text</p>",
      "<section data-id='1'><button>Ok</button></section>",
    ),
    fc.string({ maxLength: 60 }),
  )
  .filter((chunk) => !/draugh-props/i.test(chunk));

const mdLineWordArb = fc.oneof(fc.stringMatching(/^[a-zA-Z0-9_.,:;!?$@#%&*+=()[\]{}é日本]{1,12}$/), fc.constant("🚀"));

const mdLineArb = fc.array(mdLineWordArb, { minLength: 1, maxLength: 6 }).map((words) => words.join(" "));

const mdBlockArb = fc.oneof(
  fc.tuple(fc.integer({ min: 1, max: 6 }), mdLineArb).map(([level, text]) => `${"#".repeat(level)} ${text}`),
  fc.constantFrom("#", "##", "### ", "# # #", "  # Indented", "####### Seven"),
  fc
    .tuple(mdLineArb, fc.boolean(), fc.option(mdLineArb, { nil: undefined }))
    .map(([first, hardBreak, second]) =>
      second === undefined ? first : `${first}${hardBreak ? "  " : ""}\n${second}`,
    ),
  fc.array(mdLineArb, { minLength: 1, maxLength: 3 }).map((items) => items.map((item) => `- ${item}`).join("\n")),
  fc.array(mdLineArb, { minLength: 1, maxLength: 3 }).map((items) => items.map((item) => `> ${item}`).join("\n")),
  fc
    .tuple(
      fc.constantFrom("```", "~~~"),
      fc.constantFrom("", "ts", "md"),
      fc.array(mdLineArb, { minLength: 0, maxLength: 3 }),
    )
    .map(([fence, lang, lines]) => `${fence}${lang}\n${lines.join("\n")}\n${fence}`),
  fc.constantFrom(
    "---",
    "***",
    "    const x = 1;\n    const y = 2;",
    "| a | b |\n| --- | --- |\n| 1 | 2 |",
    "Heading\n=======",
    "# Trailing   ",
    "Paragraph  ",
  ),
);

const markdownDocArb = fc
  .record({
    leading: fc.constantFrom("", "\n", "\r\n", "\n\n", "\r\n\r\n"),
    blocks: fc.array(mdBlockArb, { minLength: 1, maxLength: 7 }),
    seps: fc.array(fc.constantFrom("\n", "\n\n", "\r\n", "\r\n\r\n", "\n  \n"), { minLength: 6, maxLength: 6 }),
    trailing: fc.constantFrom("", "\n", "\r\n", "\n\n", "\r\n\r\n", "\n  \n"),
  })
  .map(({ leading, blocks, seps, trailing }) => {
    let out = leading + blocks[0]!;
    for (let i = 1; i < blocks.length; i += 1) {
      out += seps[i - 1]! + blocks[i]!;
    }
    return out + trailing;
  });

const hostileAtomArb = fc.constantFrom(
  "</script>",
  "</SCRIPT>",
  "</script >",
  "<script>alert(1)</script>",
  "<script src=//evil.test/x.js></script>",
  "<img src=x onerror=alert(1)>",
  "<svg onload=alert(1)>",
  "<iframe src=javascript:alert(1)></iframe>",
  "</template><script>alert(1)</script>",
  "<!--",
  "-->",
  "&lt;&gt;&quot;&#39;&amp;",
  "```",
  "~~~",
  "`inline`",
  "日本語 🚀",
  "\0",
  "\r\n",
  "\n",
);

const hostilePayloadArb = fc
  .array(fc.oneof(hostileAtomArb, fc.string({ maxLength: 24 })), { minLength: 1, maxLength: 8 })
  .map((parts) => parts.join(""));

const coordArb = fc.double({ min: -5000, max: 5000, noNaN: true, noDefaultInfinity: true }).map(normalizeZero);
const dimArb = fc.double({ min: 1, max: 2400, noNaN: true, noDefaultInfinity: true });

const boundsArb: fc.Arbitrary<Bounds> = fc.record({
  x: coordArb,
  y: coordArb,
  w: dimArb,
  h: dimArb,
});

const sizeArb: fc.Arbitrary<Size> = fc.record({
  w: dimArb,
  h: dimArb,
});

const paletteArb = fc.constantFrom(...PALETTES);

const assertValidControl = (control: Control, value: unknown): void => {
  expect(fitsControl(control, value)).toBe(true);
  if (control.type !== "range") return;
  expect(Number.isFinite(control.min)).toBe(true);
  expect(Number.isFinite(control.max)).toBe(true);
  expect(control.min).toBeLessThan(control.max);
  if (control.step === undefined) return;
  expect(Number.isFinite(control.step)).toBe(true);
  expect(control.step).toBeGreaterThan(0);
};

const assertValidCardProps = (parsed: CardProps | null): void => {
  if (parsed === null) return;
  expect(parsed.controls.length).toBeGreaterThan(0);
  expect(parsed.controls.length).toBeLessThanOrEqual(MAX_CONTROLS);
  expect(new Set(parsed.controls.map((c) => c.key)).size).toBe(parsed.controls.length);
  for (const control of parsed.controls) {
    assertValidControl(control, parsed.values[control.key]);
  }
};

const extractSandboxBody = (doc: string): string => {
  const startToken = "</head><body>";
  const endToken = "</body></html>";
  const start = doc.indexOf(startToken);
  const end = doc.lastIndexOf(endToken);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return doc.slice(start + startToken.length, end);
};

describe("properties/markdown-blocks", () => {
  it("round-trips generated Markdown documents verbatim when blocks are unchanged", () => {
    fc.assert(
      fc.property(markdownDocArb, (source) => {
        const blocks = readBlocks(source);
        expect(joinMarkdown(source, blocks)).toBe(source);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("never throws and preserves block text on arbitrary unicode/delimiter strings", () => {
    const rawMdArb = fc
      .array(
        fc.oneof(
          fc.constantFrom("#", "## ", "> ", "- ", "```", "~~~", "\n", "\r\n", "\r", "  ", "---", "| a |"),
          fc.string({ maxLength: 16 }),
        ),
        { minLength: 0, maxLength: 12 },
      )
      .map((parts) => parts.join(""));

    fc.assert(
      fc.property(rawMdArb, (source) => {
        const blocks = readBlocks(source);
        const joined = joinMarkdown(source, blocks);
        expect(typeof joined).toBe("string");
        for (const block of blocks) {
          if (block.text.trim()) expect(joined).toContain(block.text);
        }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("reorders blocks as an exact permutation that preserves every non-empty block text", () => {
    fc.assert(
      fc.property(markdownDocArb, fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 50 }), (source, a, b) => {
        const blocks = readBlocks(source);
        if (blocks.length === 0) return;
        const from = a % blocks.length;
        const to = b % blocks.length;
        const moved = moveBlock(blocks, from, to);

        expect(moved).toHaveLength(blocks.length);
        const sortedOriginal = blocks.map((block) => block.text).toSorted();
        const sortedMoved = moved.map((block) => block.text).toSorted();
        expect(sortedMoved).toEqual(sortedOriginal);

        const restored = moveBlock(moved, to, from);
        expect(restored).toEqual(blocks);
        expect(joinMarkdown(source, restored)).toBe(source);

        const joinedMoved = joinMarkdown(source, moved);
        for (const block of moved) {
          if (block.text.trim()) expect(joinedMoved).toContain(block.text);
        }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("properties/card-props", () => {
  it("round-trips instanceContent and parseInstance while escaping embedded script tags", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 60 }), hostilePayloadArb), propValuesArb, (source, values) => {
        const html = instanceContent({ source, values });
        expect(html.match(/<\/script/gi)).toHaveLength(1);
        expect(parseInstance(html)).toEqual({ source, values });
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("never throws on arbitrary hostile HTML/JSON and always enforces MAX_CONTROLS and finite bounds", () => {
    const semiValidControlArb = fc.record({
      key: fc.oneof(propKeyArb, fc.constantFrom("constructor", "prototype", "__proto__", "1bad", "", "a".repeat(41))),
      label: fc.oneof(shortTextArb, fc.constantFrom("", "x".repeat(81), null, 42)),
      type: fc.constantFrom("range", "toggle", "select", "color", "unknown"),
      min: fc.oneof(finiteNumberArb, fc.constantFrom(null, "0", 10)),
      max: fc.oneof(finiteNumberArb, fc.constantFrom(null, "10", 0)),
      step: fc.oneof(fc.constantFrom(undefined, 0, -1, 0.5, 1, "1")),
      options: fc.oneof(fc.array(fc.oneof(shortTextArb, fc.constant("")), { maxLength: 5 }), fc.constant("not-array")),
      default: fc.oneof(propValueArb, fc.constant(null)),
    });

    const hostilePropsRawArb = fc.oneof(
      fc.string({ maxLength: 200 }),
      hostilePayloadArb,
      fc.string({ maxLength: 100 }).map((body) => `<script type="application/json" id="draugh-props">${body}</script>`),
      fc
        .record({
          controls: fc.array(semiValidControlArb, { maxLength: 68 }),
          values: fc.oneof(propValuesArb, fc.constant([]), fc.constant(null)),
        })
        .map((spec) => JSON.stringify(spec)),
    );

    fc.assert(
      fc.property(hostilePropsRawArb, (raw) => {
        expect(() => parseInstance(raw)).not.toThrow();
        assertValidCardProps(parseCardProps(raw));
        assertValidCardProps(cardPropsIn(raw));
      }),
      { seed: SEED, numRuns: 250 },
    );
  });

  it("round-trips updateProps without corrupting unrelated surrounding HTML", () => {
    fc.assert(
      fc.property(
        controlsWithEditsArb,
        safeHtmlChunkArb,
        safeHtmlChunkArb,
        ({ controls, initial, edited }, prefix, suffix) => {
          const html = `${prefix}<script type="application/json" id="draugh-props">${scriptJson({ controls, values: initial })}</script>${suffix}`;
          const expected = cardPropsIn(html);
          expect(expected).not.toBeNull();
          if (expected === null) return;

          const updated = updateProps(html, expected, edited);
          expect(updated).not.toBeNull();
          if (updated === null) return;

          expect(updated.startsWith(prefix)).toBe(true);
          expect(updated.endsWith(suffix)).toBe(true);
          const reparsed = cardPropsIn(updated);
          expect(reparsed).not.toBeNull();
          expect(reparsed?.values).toEqual(resolveValues(controls, {}, edited));
          expect(updateProps(updated, expected, { __unknown__: 1 })).toBeNull();
        },
      ),
      { seed: SEED, numRuns: 150 },
    );
  });
});

describe("properties/projection", () => {
  const nonEmptyNoNulArb = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !s.includes("\0"));
  const slugArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,20}$/);
  const boardIdArb = slugArb.map((s) => parseBoardId(s)!);
  const cardIdArb = slugArb.map((s) => parseCardId(s)!);
  const safeNonNegIntArb = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });
  const markIdArb = fc.integer({ min: 1, max: 999_999_999_999 }).map((n) => parseMarkId(`m${n}`)!);

  it("round-trips feed, index, and mark cursors", () => {
    fc.assert(
      fc.property(nonEmptyNoNulArb, boardIdArb, cardIdArb, (updatedAt, boardId, cardId) => {
        const encoded = encodeFeedCursor({ updatedAt, boardId, cardId });
        expect(decodeFeedCursor(encoded)).toEqual({ updatedAt, boardId, cardId });
      }),
      { seed: SEED, numRuns: 200 },
    );

    fc.assert(
      fc.property(safeNonNegIntArb, markIdArb, (seq, id) => {
        expect(decodeIndexCursor(encodeIndexCursor(seq))).toBe(seq);
        expect(decodeMarkCursor(encodeIndexCursor(seq))).toEqual({ seq, id: null });
        expect(decodeMarkCursor(encodeMarkCursor({ seq, id }))).toEqual({ seq, id });
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("never throws when decoding arbitrary/hostile strings as cursors and always returns null or a valid cursor", () => {
    const structuredCursorPayloadArb = fc
      .array(fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom("0", "01", "-1", "m0", "m1", "9007199254740993")), {
        minLength: 0,
        maxLength: 5,
      })
      .map((parts) => Buffer.from(parts.join("\0"), "utf8").toString("base64url"));

    const cursorInputArb = fc.oneof(
      fc.string({ maxLength: 120 }),
      hostilePayloadArb,
      structuredCursorPayloadArb,
      fc.string({ maxLength: 80 }).map((raw) => Buffer.from(raw, "utf8").toString("base64url")),
    );

    fc.assert(
      fc.property(cursorInputArb, (raw) => {
        const feed = decodeFeedCursor(raw);
        if (feed !== null) {
          expect(feed.updatedAt.length).toBeGreaterThan(0);
          expect(feed.boardId.length).toBeGreaterThan(0);
          expect(feed.cardId.length).toBeGreaterThan(0);
          expect(feed.updatedAt).not.toContain("\0");
          expect(feed.boardId).not.toContain("\0");
          expect(feed.cardId).not.toContain("\0");
        }

        const idx = decodeIndexCursor(raw);
        if (idx !== null) {
          expect(Number.isSafeInteger(idx)).toBe(true);
          expect(idx).toBeGreaterThanOrEqual(0);
        }

        const mark = decodeMarkCursor(raw);
        if (mark !== null) {
          expect(Number.isSafeInteger(mark.seq)).toBe(true);
          expect(mark.seq).toBeGreaterThanOrEqual(0);
          if (mark.id !== null) {
            expect(parseMarkId(mark.id)).toBe(mark.id);
          }
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("enforces uniqueness, subset membership, and unknown-field rejection in parseFieldMask and pickEntries", () => {
    const fieldSets = [
      BOARD_FIELDS,
      CARD_DETAIL_FIELDS,
      WORKSPACE_FIELDS,
      FEED_ITEM_FIELDS,
      MARK_SUMMARY_FIELDS,
      TRACE_STEP_FIELDS,
    ] as const;

    fc.assert(
      fc.property(fc.constantFrom(...fieldSets), fc.string({ maxLength: 120 }), (allowed, raw) => {
        const result = parseFieldMask(raw, allowed);
        if (result.ok) {
          expect(result.fields.length).toBeGreaterThan(0);
          expect(new Set(result.fields).size).toBe(result.fields.length);
          for (const field of result.fields) {
            expect(allowed.has(field)).toBe(true);
          }
        }
      }),
      { seed: SEED, numRuns: 200 },
    );

    fc.assert(
      fc.property(
        fc.constantFrom(...fieldSets).chain((allowed) => {
          const list = [...allowed];
          return fc.record({
            allowed: fc.constant(allowed),
            picked: fc.array(fc.constantFrom(...list), { minLength: 1, maxLength: 10 }),
            unknown: fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/).filter((token) => !allowed.has(token)),
            pad: fc.constantFrom("", " ", "  \t "),
          });
        }),
        ({ allowed, picked, unknown, pad }) => {
          const validCsv = picked.map((field) => `${pad}${field}${pad}`).join(", ,");
          const valid = parseFieldMask(validCsv, allowed);
          expect(valid.ok).toBe(true);
          if (valid.ok) {
            expect(valid.fields).toEqual([...new Set(picked)]);
            const entries = [...allowed].map((key, index) => [key, index % 3 === 0 ? undefined : key] as const);
            const projected = pickEntries(entries, valid.fields);
            const expectedKeys = valid.fields.filter((key) => new Map(entries).get(key) !== undefined);
            expect(Object.keys(projected)).toEqual(expectedKeys);
          }

          const invalid = parseFieldMask(`${validCsv},${unknown}`, allowed);
          expect(invalid.ok).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 150 },
    );
  });
});

describe("properties/sandbox-document", () => {
  const cardId = parseCardId("prop-card")!;
  const mainOrigin = "http://127.0.0.1:4173";
  const externalOriginArb = fc.constantFrom(undefined, mainOrigin);

  it("never throws or injects unescaped script breakouts for hostile md cards", async () => {
    const mdHostileArb = fc
      .tuple(hostilePayloadArb, hostilePayloadArb, fc.boolean())
      .map(([a, b, withMermaid]) =>
        withMermaid
          ? `# ${a}\n\n${b}\n\n\`\`\`mermaid\ngraph TD\n  A[${a}] --> B[${b}]\n\`\`\``
          : `# ${a}\n\n${b}\n\n[link](javascript:alert(1))\n\n![img](javascript:alert(1))\n\n\`\`\`html\n${a}\n\`\`\``,
      );

    await fc.assert(
      fc.asyncProperty(mdHostileArb, paletteArb, externalOriginArb, async (content, palette, externalOrigin) => {
        const doc = await renderSandboxDocument(
          { id: cardId, kind: "md", content },
          palette,
          mainOrigin,
          [],
          mainOrigin,
          externalOrigin,
        );
        expect(doc.startsWith("<!doctype html>")).toBe(true);
        const body = extractSandboxBody(doc);
        expect(body).not.toMatch(/<\/?script\b/i);
        expect(body).not.toMatch(/<img\b[^>]*\bonerror\s*=/i);
        expect(body).not.toMatch(/<svg\b[^>]*\bonload\s*=/i);
      }),
      { seed: SEED, numRuns: 30 },
    );
  });

  it("never throws or injects unescaped script breakouts for hostile code cards", async () => {
    await fc.assert(
      fc.asyncProperty(
        hostilePayloadArb,
        hostilePayloadArb,
        fc.constantFrom(undefined, "ts", "html", "json"),
        paletteArb,
        externalOriginArb,
        async (content, filename, language, palette, externalOrigin) => {
          const doc = await renderSandboxDocument(
            {
              id: cardId,
              kind: "code",
              content,
              meta: language === undefined ? { filename } : { filename, language },
            },
            palette,
            mainOrigin,
            [],
            mainOrigin,
            externalOrigin,
          );
          expect(doc.startsWith("<!doctype html>")).toBe(true);
          const body = extractSandboxBody(doc);
          const scriptMatches = body.match(/<script\b/gi) ?? [];
          const closeMatches = body.match(/<\/script/gi) ?? [];
          expect(scriptMatches).toHaveLength(1);
          expect(closeMatches).toHaveLength(1);
          const scriptIdx = body.indexOf("<script>(() => {const code = ");
          expect(scriptIdx).toBeGreaterThan(0);
          const renderedCode = body.slice(0, scriptIdx);
          expect(renderedCode).not.toMatch(/<\/?script\b/i);
          expect(renderedCode).not.toMatch(/<img\b[^>]*\bonerror\s*=/i);
          expect(body.endsWith("</script></section>")).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  });

  it("never throws or injects unescaped script breakouts for hostile diff cards", async () => {
    const singleLineHostileArb = hostilePayloadArb.map((s) => s.replace(/[\r\n]+/g, " "));
    const diffPayloadArb = fc.oneof(
      hostilePayloadArb,
      fc
        .tuple(singleLineHostileArb, singleLineHostileArb, singleLineHostileArb)
        .map(([file, before, after]) => `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-${before}\n+${after}\n`),
      fc
        .tuple(hostilePayloadArb, hostilePayloadArb, hostilePayloadArb)
        .map(([filename, before, after]) => JSON.stringify({ files: [{ filename, before, after }] })),
    );

    await fc.assert(
      fc.asyncProperty(
        diffPayloadArb,
        fc.constantFrom("unified" as const, "split" as const),
        paletteArb,
        externalOriginArb,
        async (content, diffLayout, palette, externalOrigin) => {
          const doc = await renderSandboxDocument(
            { id: cardId, kind: "diff", content, meta: { diffLayout } },
            palette,
            mainOrigin,
            [],
            mainOrigin,
            externalOrigin,
          );
          expect(doc.startsWith("<!doctype html>")).toBe(true);
          const body = extractSandboxBody(doc);
          expect(body).not.toMatch(/<\/?script\b/i);
          expect(body).not.toMatch(/<img\b[^>]*\bonerror\s*=/i);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("never throws or injects unescaped script breakouts for hostile trace cards", async () => {
    const tracePayloadArb = fc.oneof(
      hostilePayloadArb,
      fc.tuple(hostilePayloadArb, hostilePayloadArb, hostilePayloadArb).map(([title, stepTitle, detail]) =>
        JSON.stringify({
          title,
          steps: [{ kind: "tool", title: stepTitle, detail, status: "ok", durationMs: 42 }],
        }),
      ),
    );

    await fc.assert(
      fc.asyncProperty(tracePayloadArb, paletteArb, externalOriginArb, async (content, palette, externalOrigin) => {
        const doc = await renderSandboxDocument(
          { id: cardId, kind: "trace", content },
          palette,
          mainOrigin,
          [],
          mainOrigin,
          externalOrigin,
        );
        expect(doc.startsWith("<!doctype html>")).toBe(true);
        const body = extractSandboxBody(doc);
        expect(body).not.toMatch(/<\/?script\b/i);
        expect(body).not.toMatch(/<img\b[^>]*\bonerror\s*=/i);
      }),
      { seed: SEED, numRuns: 50 },
    );
  });
});

describe("properties/placement-and-geometry", () => {
  it("autoCardOrigin always produces finite positive-dimension rects that never overlap existing frames", () => {
    fc.assert(
      fc.property(
        fc.array(boundsArb, { minLength: 0, maxLength: 16 }),
        sizeArb,
        fc.integer({ min: -1, max: 15 }),
        fc.integer({ min: -1, max: 15 }),
        (frames, size, parentPick, grandparentPick) => {
          const parent = parentPick >= 0 && frames.length > 0 ? frames[parentPick % frames.length]! : null;
          const grandparent =
            parent !== null && grandparentPick >= 0 && frames.length > 0
              ? frames[grandparentPick % frames.length]!
              : null;
          const origin = autoCardOrigin(frames, parent, size, grandparent);
          const placed: Bounds = { x: origin.x, y: origin.y, w: size.w, h: size.h };

          expect(Number.isFinite(placed.x)).toBe(true);
          expect(Number.isFinite(placed.y)).toBe(true);
          expect(Number.isFinite(placed.w) && placed.w > 0).toBe(true);
          expect(Number.isFinite(placed.h) && placed.h > 0).toBe(true);

          for (const frame of frames) {
            expect(overlaps(frame, placed)).toBe(false);
          }
        },
      ),
      { seed: SEED, numRuns: 250 },
    );
  });

  it("sequential childOrigin placement avoids cards, canvas frames, shapes, and primitives", () => {
    const author = parseInstanceId("agent@prop")!;

    fc.assert(
      fc.property(
        fc.array(fc.tuple(sizeArb, fc.integer({ min: -1, max: 10 })), { minLength: 2, maxLength: 8 }),
        boundsArb,
        boundsArb,
        fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, noDefaultInfinity: true }),
        (steps, frameBox, shapeBox, rotation) => {
          const cards: Array<{ readonly id: CardId; readonly frame: Bounds & { readonly zIndex: number } }> = [];
          const edges: Array<{ readonly from: CardId; readonly to: CardId }> = [];
          const canvasFrames: ReadonlyArray<CanvasFrame> = [{ id: "f1", name: "Group", ...frameBox }];
          const canvasShapes: ReadonlyArray<CanvasShape> = [
            {
              id: "s1",
              kind: "rect",
              seed: 1,
              x1: shapeBox.x,
              y1: shapeBox.y,
              x2: shapeBox.x + shapeBox.w,
              y2: shapeBox.y + shapeBox.h,
              rotation,
            },
          ];
          const agentPrimitives: ReadonlyArray<AgentPrimitive> = [
            { id: "p1", kind: "rect", x: 50, y: 50, w: -80, h: -60, color: "#2f3cff", author },
          ];
          const primitiveBounds: Bounds = { x: -30, y: -10, w: 80, h: 60 };

          for (let i = 0; i < steps.length; i += 1) {
            const [size, parentPick] = steps[i]!;
            const parentId = parentPick >= 0 && cards.length > 0 ? cards[parentPick % cards.length]!.id : undefined;
            const scene: Scene = {
              cards,
              edges,
              canvasShapes,
              canvasFrames,
              agentPrimitives,
              marks: [],
            };
            const origin = childOrigin(scene, parentId, size);
            const placed: Bounds & { readonly zIndex: number } = {
              x: origin.x,
              y: origin.y,
              w: size.w,
              h: size.h,
              zIndex: i,
            };
            expect(Number.isFinite(placed.x) && Number.isFinite(placed.y)).toBe(true);
            expect(overlaps(frameBox, placed)).toBe(false);
            expect(overlaps(primitiveBounds, placed)).toBe(false);
            for (const existing of cards) {
              expect(overlaps(existing.frame, placed)).toBe(false);
            }
            const id = parseCardId(`c${i}`)!;
            cards.push({ id, frame: placed });
            if (parentId !== undefined) edges.push({ from: parentId, to: id });
          }
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("placeBeside returns finite non-overlapping placement relative to target and satisfies union/grown invariants", () => {
    fc.assert(
      fc.property(
        boundsArb,
        sizeArb,
        fc.option(fc.constantFrom<Side>(...SIDES), { nil: undefined }),
        fc.array(boundsArb, { minLength: 1, maxLength: 8 }),
        fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
        (target, size, side, boxes, pad) => {
          const placed = placeBeside(target, size, [target], side);
          expect(SIDES).toContain(placed.side);
          if (side !== undefined) expect(placed.side).toBe(side);
          expect(placed.box.w).toBe(size.w);
          expect(placed.box.h).toBe(size.h);
          expect(Number.isFinite(placed.box.x) && Number.isFinite(placed.box.y)).toBe(true);
          expect(overlaps(target, placed.box)).toBe(false);

          const union = unionBounds(boxes);
          const unionRev = unionBounds([...boxes].toReversed());
          expect(union).toEqual(unionRev);
          for (const box of boxes) {
            expect(union.x).toBeLessThanOrEqual(box.x);
            expect(union.y).toBeLessThanOrEqual(box.y);
            expect(union.x + union.w).toBeGreaterThanOrEqual(box.x + box.w - 1e-9);
            expect(union.y + union.h).toBeGreaterThanOrEqual(box.y + box.h - 1e-9);
          }

          const grown = grownBounds(target, pad);
          expect(grown.x).toBeCloseTo(target.x - pad, 6);
          expect(grown.y).toBeCloseTo(target.y - pad, 6);
          expect(grown.w).toBeCloseTo(target.w + pad * 2, 6);
          expect(grown.h).toBeCloseTo(target.h + pad * 2, 6);
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });
});
