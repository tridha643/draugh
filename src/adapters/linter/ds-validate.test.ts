import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadTriSiteRules, validateDesign } from "./ds-validate.ts";

const rules = loadTriSiteRules();
const lint = (source: string, fileName = "card.html") => validateDesign(rules, source, fileName);
const rulesOf = (source: string, fileName?: string) => lint(source, fileName).issues.map((i) => i.rule);

const CLEAN_CARD = `<!doctype html>
<style>
  :root { --night: #101028; --ink: #f2f2f2; }
  [data-theme="light"] { --ink: #111113; }
  main { color: var(--ink); padding: 16px 24px; gap: 12px; margin: 0; border-radius: 3px; }
  h1 { font-family: "Geist Serif"; font-weight: 400; }
  .kpi { font-variant-numeric: lining-nums tabular-nums; }
  .avatar { border-radius: 9999px; }
  .mask { mask-image: linear-gradient(#000, #fff); }
</style>
<main><h1>Draugh</h1><span class="kpi">42</span><button class="btn-primary">Ship</button><a href="#">Later</a></main>`;

describe("adapters/linter/ds-validate", () => {
  it("passes a tri-site card with zero issues and no next steps", () => {
    expect(lint(CLEAN_CARD)).toEqual({
      ruleset: "tri-site-design-system (https://tri-site.vercel.app)",
      errorCount: 0,
      warnCount: 0,
      issues: [],
      nextSteps: [],
    });
  });

  it("no-raw-color flags hex outside token blocks and suggests the matching token", () => {
    const report = lint(`<style>\n:root { --blue: #2f3cff; }\np { color: #2F3CFF; }\nb { color: #123456; }\n</style>`);
    expect(report.issues).toEqual([
      {
        rule: "no-raw-color",
        severity: "error",
        line: 3,
        token: "#2F3CFF",
        message: "Raw hex #2F3CFF bypasses the tri-site token palette. Replace with var(--blue).",
        fix: "Replace raw hex colors with var(--token) from the active palette, or define them inside :root.",
      },
      {
        rule: "no-raw-color",
        severity: "error",
        line: 4,
        token: "#123456",
        message:
          "Raw hex #123456 bypasses the tri-site token palette. Replace with var(--night | --ink | --soft | --rule | --blue).",
        fix: "Replace raw hex colors with var(--token) from the active palette, or define them inside :root.",
      },
    ]);
    expect(rulesOf(`<p style='color:#fff'>x</p>`)).toEqual(["no-raw-color"]);
    expect(rulesOf(`<p style="background: url(data:image/png;base64,#abc)">x</p>`)).toEqual([]);
    expect(rulesOf(`<style>.dark { --x: #fff; }</style><a href="#top">#top</a>`)).toEqual([]);
  });

  it("ignores script bodies so JS strings are not read as markup or CSS", () => {
    const source = `<script>\nconst css = '<style>p{color:#fff}</style>';\nconst b = '<button class="btn-primary">';\n</script>\n<p>ok</p>`;
    expect(lint(source).issues).toEqual([]);
  });

  it("no-bold-headings flags 600+ and bold, allowing 600 only on mono lines", () => {
    const report = lint(
      `<style>\nh1 { font-weight: 700; }\nh2 { font-weight:bold }\n.m { font-family: "IBM Plex Mono"; font-weight: 600; }\n.s { font-weight: 600; }\n.k { font-family: var(--mono); font-weight: 800; }\n.n { font-weight: 500; }\n</style>`,
    );
    expect(report.issues.map((i) => [i.rule, i.line, i.token])).toEqual([
      ["no-bold-headings", 2, "font-weight: 700"],
      ["no-bold-headings", 3, "font-weight: bold"],
      ["no-bold-headings", 5, "font-weight: 600"],
      ["no-bold-headings", 6, "font-weight: 800"],
    ]);
    expect(report.issues[0]?.message).toBe(
      'Weight "700" violates tri-site typography (serif 400, sans 400-500). Use scale or 500 instead.',
    );
  });

  it("no-one-off-values flags off-rhythm spacing and suggests the snapped value", () => {
    const report = lint(
      `<style>\np { padding: 13px 16px; margin-left: 22px; gap: 15px; margin: 101px; padding-top: 6px; }\n</style>`,
    );
    expect(report.issues.map((i) => [i.token, i.message])).toEqual([
      ["padding: 13px", "Arbitrary padding 13px breaks the tri-site 4px rhythm. Snap to 12px."],
      ["gap: 15px", "Arbitrary gap 15px breaks the tri-site 4px rhythm. Snap to 16px."],
    ]);
    expect(rulesOf(`<p style="padding: 99px">x</p>`)).toEqual(["no-one-off-values"]);
    expect(lint(`<p style="padding: 100px; margin : 2.5px">x</p>`).issues.map((i) => i.token)).toEqual([
      "margin: 2.5px",
    ]);
    expect(rulesOf(`<p style="padding: 98px 6px 10px 22px">x</p>`)).toEqual(["no-one-off-values"]);
    expect(rulesOf(`<p style="padding: 52px 0px; margin: 92px">x</p>`)).toEqual([]);
  });

  it("crisp-frame-radius rejects bubbly 15-89px radii but allows frames and pills", () => {
    expect(
      rulesOf(`<style>a{border-radius:14px} b{border-radius:15px} c{border-radius:89px} d{border-radius:90px}</style>`),
    ).toEqual(["crisp-frame-radius", "crisp-frame-radius"]);
    expect(lint(`<p style="border-radius: 24px">x</p>`).issues[0]?.message).toBe(
      "Bubbly border-radius: 24px breaks tri-site architectural geometry (3px frames, 14px max).",
    );
  });

  it("limit-per-view allows one primary action and reports the second", () => {
    const one = `<button class="btn-primary">A</button><a class="ghost">B</a>`;
    expect(rulesOf(one)).toEqual([]);
    const three = `<button class="btn-primary">A</button>\n<a class="x primary-cta">B</a>\n<Button variant="primary">C</Button>`;
    expect(lint(three).issues).toEqual([
      {
        rule: "limit-per-view",
        severity: "error",
        line: 2,
        token: '<a class="x primary-cta">',
        message: "Found 3 primary actions in one view (max 1). Downgrade secondary actions to ghost or link.",
        fix: "Keep one primary action per card; restyle the rest as ghost buttons or links.",
      },
    ]);
  });

  it("no-stacked-headers flags boxed top chrome and card header bars", () => {
    const report = lint(
      `<main>\n<header class="topbar">T</header>\n<div class="card card-header-bar">H</div>\n<div class="toolbar">ok</div>\n</main>`,
    );
    expect(report.issues.map((i) => [i.rule, i.line])).toEqual([
      ["no-stacked-headers", 2],
      ["no-stacked-headers", 3],
    ]);
    expect(report.issues[0]?.message).toContain('Boxed top/card chrome "<header class="topbar">..."');
  });

  it("require-reduced-motion demands a guard for keyframes or transitions", () => {
    expect(rulesOf(`<style>@keyframes spin { to { rotate: 1turn; } }</style>`)).toEqual(["require-reduced-motion"]);
    expect(rulesOf(`<p style="transition: opacity 200ms">x</p>`)).toEqual(["require-reduced-motion"]);
    expect(
      rulesOf(
        `<style>p { transition: opacity 200ms } @media (prefers-reduced-motion: reduce) { p { transition: none } }</style>`,
      ),
    ).toEqual([]);
    expect(lint(`<style>@keyframes a {}</style>`).issues[0]).toMatchObject({ line: 1 });
  });

  it("require-tabular-nums warns once per metric class without tabular figures", () => {
    const source = `<style>\n.big { font-size: 48px; }\n.big-label { color: var(--soft); }\nmain .metric { color: var(--ink); }\n.metric:hover { font-variant-numeric: tabular-nums; }\n.kpi, .big { color: var(--ink); }\n</style>`;
    const report = lint(source);
    expect(report.errorCount).toBe(0);
    expect(report.warnCount).toBe(2);
    expect(report.issues).toEqual([
      {
        rule: "require-tabular-nums",
        severity: "warn",
        line: 2,
        token: ".big",
        message: ".big shows metrics without font-variant-numeric: lining-nums tabular-nums.",
        fix: "Add font-variant-numeric: lining-nums tabular-nums to .big, .kpi, and .metric rules.",
      },
      {
        rule: "require-tabular-nums",
        severity: "warn",
        line: 6,
        token: ".kpi",
        message: ".kpi shows metrics without font-variant-numeric: lining-nums tabular-nums.",
        fix: "Add font-variant-numeric: lining-nums tabular-nums to .big, .kpi, and .metric rules.",
      },
    ]);
    expect(report.nextSteps).toEqual([
      "Add font-variant-numeric: lining-nums tabular-nums to .big, .kpi, and .metric rules.",
      "Call get_design_guide for the full token list, then retry write_card.",
    ]);
  });

  it("lints raw stylesheets without markup-only rules", () => {
    const css = `p { color: #fff; }\n.topbar { padding: 13px; }`;
    expect(lint(css, "theme.CSS").issues.map((i) => [i.rule, i.line])).toEqual([
      ["no-raw-color", 1],
      ["no-one-off-values", 2],
    ]);
    expect(rulesOf(`<header class="topbar"></header><b class="btn-primary"></b>`, "x.css")).toEqual([]);
  });

  it("collects one next step per failing rule in rule order", () => {
    const report = lint(
      `<style>p{color:#fff;font-weight:700;padding:13px;border-radius:24px;transition:all 1s}</style>`,
    );
    expect(report.errorCount).toBe(5);
    expect(report.nextSteps).toEqual([
      "Replace raw hex colors with var(--token) from the active palette, or define them inside :root.",
      "Drop font-weight to 400 (serif) or 500 (sans/mono); use size, not weight, for hierarchy.",
      "Snap padding, margin, and gap to the 4px spacing scale.",
      "Use 3px frame corners (14px max).",
      "Add @media (prefers-reduced-motion: reduce) that disables animations and transitions.",
      "Call get_design_guide for the full token list, then retry write_card.",
    ]);
    const chrome = lint(`<header class="hud-top"></header><a class="btn-primary"></a><a class="btn-primary"></a>`);
    expect(chrome.nextSteps.slice(0, 2)).toEqual([
      "Keep one primary action per card; restyle the rest as ghost buttons or links.",
      "Remove boxed header bars; float a bare 11px mono label above the frame instead.",
    ]);
  });

  it("reads limits from a custom ruleset file", () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-rules-"));
    const path = join(dir, "rules.json");
    writeFileSync(
      path,
      JSON.stringify({
        name: "custom",
        source: "test",
        tokens: { colors: { "--paper": "#fafafa" }, spacing: { allowedPx: [13] } },
        rules: { "limit-per-view": { maxPrimaryActions: 2 }, "crisp-frame-radius": { maxFrameRadiusPx: 20 } },
      }),
    );
    const custom = loadTriSiteRules(path);
    const source = `<p style="padding: 13px; border-radius: 20px; color: #FAFAFA"></p><a class="btn-primary"></a><a class="btn-primary"></a>`;
    const report = validateDesign(custom, source, "c.html");
    expect(report.ruleset).toBe("custom (test)");
    expect(report.issues.map((i) => i.message)).toEqual([
      "Raw hex #FAFAFA bypasses the tri-site token palette. Replace with var(--paper).",
    ]);
    expect(() => loadTriSiteRules(join(dir, "missing.json"))).toThrow();
  });

  it("reads every CSS source form: attributed style tags, spaced and single-quoted style attributes", () => {
    const source = `<style media="screen">p{color:#111}</style>\n<p style = "color:#222">a</p>\n<p style = 'color:#333'>b</p>`;
    expect(lint(source).issues.map((i) => [i.token, i.line])).toEqual([
      ["#111", 1],
      ["#222", 2],
      ["#333", 3],
    ]);
  });

  it("exempts mask-image, data URIs, and mono 600 anywhere on the line, even the last line", () => {
    expect(rulesOf(`<style>\n.m { background: #000; mask-image: linear-gradient(red, blue); }\n</style>`)).toEqual([]);
    expect(rulesOf(`<p style="background: #000 url(data:image">x</p>`)).toEqual([]);
    expect(rulesOf(`<style>\n.b { font-weight: 600; font-family: "Geist Mono"; }\n</style>`)).toEqual([]);
    expect(rulesOf(`<p style="font-weight : 700">x</p>`)).toEqual(["no-bold-headings"]);
    expect(rulesOf(`<p style="border-radius : 24px">x</p>`)).toEqual(["crisp-frame-radius"]);
  });

  it("strips scripts with attributes from markup but not from stylesheets", () => {
    expect(rulesOf(`<script type="module">const s = '<p style="color:#fff">';</script>`)).toEqual([]);
    expect(rulesOf(`/* <script> */ p { color: #fff; } /* </script> */`, "x.css")).toEqual(["no-raw-color"]);
  });

  it("matches primary actions and stacked headers regardless of attribute order and spacing", () => {
    const primaries = [
      `<button type="button" class = "lg btn-primary wide" id="a">A</button>`,
      `<a href="/x" variant = 'primary' data-x="1">B</a>`,
    ].join("\n");
    expect(lint(primaries).issues.map((i) => [i.rule, i.line])).toEqual([["limit-per-view", 2]]);
    const headers = `<div id="h" class = "x widget-header y" data-a="1">x</div><header role="banner" class='top-chrome'></header>`;
    expect(rulesOf(headers)).toEqual(["no-stacked-headers", "no-stacked-headers"]);
  });

  it("reports the reduced-motion issue verbatim and accepts spaced declarations", () => {
    expect(lint(`<p style="transition : opacity 1s">x</p>`).issues).toEqual([
      {
        rule: "require-reduced-motion",
        severity: "error",
        line: 1,
        token: "@media (prefers-reduced-motion: reduce)",
        message: "Animations or transitions without an @media (prefers-reduced-motion: reduce) guard.",
        fix: "Add @media (prefers-reduced-motion: reduce) that disables animations and transitions.",
      },
    ]);
    expect(rulesOf(`<style>@keyframes a {} @media (prefers-reduced-motion : reduce) {}</style>`)).toEqual([]);
    expect(rulesOf(`<style>.kpi { font-variant-numeric : tabular-nums; }</style>`)).toEqual([]);
  });
});
