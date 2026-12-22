import { describe, expect, it } from "vitest";
import { TRACE_CARD_CSS, formatTraceDuration, renderTraceCard } from "./trace-card.ts";

const MAIN = "http://127.0.0.1:4242";
const render = (doc: unknown) => renderTraceCard(JSON.stringify(doc), MAIN);

describe("adapters/card-render/trace-card", () => {
  it("formats durations as milliseconds under a second and seconds after", () => {
    expect([0, 849.6, 999, 1000, 2540, 61_000].map(formatTraceDuration)).toEqual([
      "0ms",
      "850ms",
      "999ms",
      "1.0s",
      "2.5s",
      "61.0s",
    ]);
  });

  it("renders a titled header, the step count, and one row per step", () => {
    const html = render({
      title: "Ship <trace>",
      steps: [
        { kind: "prompt", title: "plan <it>" },
        { kind: "tool", title: "Bash ls", detail: '{"command":"ls"}\n\n→ <a.ts>', status: "error", durationMs: 2500 },
      ],
    });
    expect(html).toBe(
      '<section class="desk-trace"><header class="desk-trace__head"><h1 class="desk-trace__title">Ship &lt;trace&gt;</h1><span class="desk-trace__count">2 steps</span></header>' +
        '<ol class="desk-trace__steps">' +
        '<li class="desk-trace__step" data-kind="prompt"><div class="desk-trace__row"><span class="desk-trace__dot" data-status="none"></span><span class="desk-trace__kind">prompt</span><span class="desk-trace__label">plan &lt;it&gt;</span></div></li>' +
        '<li class="desk-trace__step" data-kind="tool"><details><summary class="desk-trace__row"><span class="desk-trace__dot" data-status="error"></span><span class="desk-trace__kind">tool</span><span class="desk-trace__label">Bash ls</span><span class="desk-trace__time">2.5s</span></summary><pre class="desk-trace__detail">{&quot;command&quot;:&quot;ls&quot;}\n\n→ &lt;a.ts&gt;</pre></details></li>' +
        "</ol></section>",
    );
  });

  it("counts a single step, falls back to a default title, and links the downloadable trace", () => {
    const one = render({
      steps: [{ kind: "message", title: "done", status: "ok", durationMs: 0 }],
      assetUrl: "/a/t.jsonl",
    });
    expect(one).toContain(
      '<h1 class="desk-trace__title">Agent trace</h1><span class="desk-trace__count">1 step</span>',
    );
    expect(one).toContain(
      `<a class="desk-trace__download" href="${MAIN}/a/t.jsonl" download rel="noopener noreferrer">Download trace</a></header><ol`,
    );
    expect(one).toContain('data-status="ok"');
    expect(one).toContain('<span class="desk-trace__time">0ms</span>');
    expect(render({ assetUrl: "https://x.dev/t.json?a=1&b=2" })).toBe(
      '<section class="desk-trace"><header class="desk-trace__head"><h1 class="desk-trace__title">Agent trace</h1><span class="desk-trace__count">0 steps</span><a class="desk-trace__download" href="https://x.dev/t.json?a=1&amp;b=2" download rel="noopener noreferrer">Download trace</a></header><p class="desk-trace__empty">Steps are in the downloadable trace.</p></section>',
    );
  });

  it("renders an empty state for content with no steps and no asset", () => {
    expect(renderTraceCard("not json", MAIN)).toBe(
      '<section class="desk-trace"><header class="desk-trace__head"><h1 class="desk-trace__title">Agent trace</h1><span class="desk-trace__count">0 steps</span></header><p class="desk-trace__empty">No trace steps.</p></section>',
    );
  });

  it("styles every class the markup uses and colours each status", () => {
    const classes = [
      "",
      "__head",
      "__title",
      "__count",
      "__time",
      "__download",
      "__steps",
      "__step",
      "__row",
      "__dot",
      "__kind",
      "__label",
      "__detail",
      "__empty",
    ];
    expect(classes.filter((name) => !TRACE_CARD_CSS.includes(`.desk-trace${name}`))).toEqual([]);
    expect(TRACE_CARD_CSS).toContain("[data-status=ok]{background:var(--color-text-success)}");
    expect(TRACE_CARD_CSS).toContain("[data-status=error]{background:var(--color-text-danger)}");
    expect(TRACE_CARD_CSS).toContain("[data-status=running]{background:var(--color-text-warning)}");
  });
});
