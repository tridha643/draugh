import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { extractCard, runLeanCard as leanCard } from "./lean-card.mjs";
import { codeHash, DRIFT_ADVICE, runModelDrift as modelDrift } from "./model-drift.mjs";
import { blocksInCard, printCard, renderBlocks } from "./review-blocks.mjs";
import { runModelCard as tlaCard } from "./tla-card.mjs";

vi.mock("node:child_process", { spy: true });

const home = process.cwd();
const eviction = readFileSync("scripts/fixtures/lean-demo/eviction.jsonl", "utf8");
let folder;
let printed;
let errors;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "review-scripts-"));
  printed = "";
  errors = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => Boolean((printed += text)));
  vi.spyOn(console, "error").mockImplementation((text) => (errors += text));
});
afterEach(() => {
  process.chdir(home);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

const write = (path, text) => {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
  return join(folder, path);
};
/** Runs a script's main in this process with a command line. */
async function run(main, ...args) {
  vi.spyOn(process, "argv", "get").mockReturnValue(["node", "script", ...args]);
  await main();
  return { printed, errors, exitCode: process.exitCode };
}

const blocks = [{ id: "a", kind: "Rule", title: "A", rows: [] }];
const describeArgs = (args, earlier) => JSON.stringify([args, earlier]);
const script = () => printCard("draw <file>", describeArgs);

test("passes arguments and the earlier card to a card script", async () => {
  expect(await run(script, "one", "two")).toEqual({ printed: '[["one","two"],null]', errors: "", exitCode: undefined });
  printed = "";
  const earlier = write("card.html", renderBlocks(blocks));
  expect((await run(script, "--since", earlier, "one", "two")).printed).toBe(JSON.stringify([["one", "two"], blocks]));
});

test.each([[[]], [["one", "--since"]], [["--since", "card.html"]]])(
  "explains how to run it when given %j",
  async (args) => {
    expect(await run(script, ...args)).toEqual({ printed: "", errors: "Usage: draw <file>", exitCode: 1 });
  },
);

test("reads the earlier card from standard input", () => {
  const program = `import { printCard } from ${JSON.stringify(resolve("scripts/review-blocks.mjs"))};
await printCard("", (args, earlier) => JSON.stringify(earlier));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", program, "x", "one", "--since", "-"], {
    input: renderBlocks(blocks),
    encoding: "utf8",
  });
  expect(child.stderr).toBe("");
  expect(JSON.parse(child.stdout)).toEqual(blocks);
});

/** Puts a `lake` on the path that logs how it was called and answers like the real one. */
function fakeLake({ build = 0, read = 0, stderr = "why" } = {}) {
  const log = join(folder, "calls");
  const lake = write(
    "bin/lake",
    `#!/bin/sh
echo "$PWD $*" >> ${log}
if [ "$1" = build ]; then echo built; echo ${stderr} >&2; exit ${build}; fi
[ ${read} = 0 ] && cat ${resolve("scripts/fixtures/lean-demo/eviction.jsonl")} && exit
echo "no output"; printf '%s' "${stderr}" >&2; exit ${read}
`,
  );
  chmodSync(lake, 0o755);
  vi.stubEnv("PATH", [join(folder, "bin"), process.env.PATH].join(delimiter));
  return () => readFileSync(log, "utf8").trim().split("\n");
}

test("builds a Lean project's root modules, then reads them", async () => {
  const calls = fakeLake();
  for (const name of ["Eviction.lean", "lakefile.lean", "README.md"]) write(`demo/${name}`, "");
  const demo = join(folder, "demo");
  expect(await run(leanCard, demo)).toEqual({
    printed: extractCard(eviction, { source: demo }),
    errors: "",
    exitCode: undefined,
  });
  const extractor = resolve("scripts/lean-extract.lean");
  expect(calls()).toEqual([`${demo} build Eviction`, `${demo} env lean --run ${extractor} Eviction`]);
  await run(leanCard, demo, "Trust.Escapes", "Other");
  expect(calls().slice(2)).toEqual([
    `${demo} build Trust.Escapes Other`,
    `${demo} env lean --run ${extractor} Trust.Escapes Other`,
  ]);
});

test("shows a saved Lean extract and what changed in it", async () => {
  const extract = write("eviction.jsonl", eviction);
  const first = extractCard(eviction, { source: extract });
  const earlier = write("card.html", first.replaceAll("Evict count fewest", "Old title"));
  expect((await run(leanCard, extract, "--since", earlier)).printed).toBe(
    extractCard(eviction, { source: extract, earlier: blocksInCard(readFileSync(earlier, "utf8")) }),
  );
  expect(printed).toContain("<em>Changed</em>");
});

test("passes on why Lean failed", async () => {
  fakeLake({ build: 1 });
  expect((await run(leanCard, folder, "A")).errors).toBe(`Lean could not build ${folder}.\nbuilt\nwhy\n`);
  errors = "";
  fakeLake({ read: 1 });
  expect((await run(leanCard, folder, "A")).errors).toBe(`Lean could not read ${folder}.\nwhy`);
  errors = "";
  fakeLake({ read: 1, stderr: "" });
  expect((await run(leanCard, folder, "A")).errors).toBe(`Lean could not read ${folder}.\nno output\n`);
  errors = "";
  vi.stubEnv("PATH", "");
  expect(await run(leanCard, folder, "A")).toMatchObject({
    errors: "Could not run lake: spawnSync lake ENOENT",
    exitCode: 1,
  });
});

const usageOf = async (main) => {
  errors = "";
  return (await run(main)).errors;
};
test("tells how to run each card script", async () => {
  expect(await usageOf(leanCard)).toBe(
    "Usage: node scripts/lean-card.mjs <lake project | extract.jsonl> [Module...] [--since <earlier card> | -] | draugh put <card> - --kind html",
  );
  expect(await usageOf(tlaCard)).toBe(
    "Usage: node scripts/tla-card.mjs <model.tla.ts> [--by <value>,<value>] [--since <earlier card> | -] | draugh put <card> - --kind html",
  );
});

test("draws a box for each value named by --by", async () => {
  const model = write(
    "lamp.tla.ts",
    "let on = false;\nlet dim = false;\nexport const flip = () => {\n  on = !on;\n};\nexport const fade = () => {\n  dim = !dim;\n};\nexport const isLamp = () => on || !on;\n",
  );
  await run(tlaCard, model, "--by", "on,dim");
  expect(printed).toContain("Shows only on and dim.");
  expect(printed).toContain("<h2>The rule holds</h2>");
  printed = "";
  await run(tlaCard, model, "--by", "dim");
  expect(printed).toContain("Shows only dim.");
}, 30_000);

/** Sets up a folder with one model, the code it copies and a checker that exits with `status`. */
function driftFolder(status = 0) {
  write("code.ts", "export const rate = 1;\nexport const cap = 2;");
  write("models/rate.tla.ts", "let rate = 1;");
  write(
    "scripts/tla.mjs",
    `import { writeFileSync } from "node:fs";\nwriteFileSync("checked", process.argv.slice(2).join());\nprocess.exit(${status});`,
  );
  process.chdir(folder);
  const save = (copies) => write("models/copies.json", JSON.stringify(copies));
  return { save, saved: () => readFileSync("models/copies.json", "utf8") };
}

test("fails and says what to do when a model drifted", () => {
  const { save } = driftFolder();
  const snapshot = { "models/rate.tla.ts": codeHash("models/rate.tla.ts") };
  save({ rate: { "code.ts#rate": codeHash("code.ts#rate"), ...snapshot } });
  modelDrift([]);
  expect([errors, process.exitCode]).toEqual(["", undefined]);
  save({ rate: { ...snapshot, "code.ts#rate": "old", "code.ts#gone": "old", "code.ts#cap": codeHash("code.ts#cap") } });
  modelDrift(["--compared"]);
  expect(errors).toBe(`rate: code.ts#rate changed\nrate: code.ts#gone no longer exists\n\n${DRIFT_ADVICE}`);
  expect(process.exitCode).toBe(1);
  errors = "";
  modelDrift(["rate"]);
  expect(errors).toContain("rate: code.ts#rate changed");
});

test("records a comparison only after the model passes", () => {
  const { save, saved } = driftFolder();
  write("models/other.tla.ts", "let other = 1;");
  save({ other: { "code.ts#cap": "old" }, rate: { "code.ts#rate": "old" } });
  modelDrift(["--compared", "rate", "other"]);
  expect(readFileSync("checked", "utf8")).toBe("models/rate.tla.ts,models/other.tla.ts");
  const now = {
    other: { "code.ts#cap": codeHash("code.ts#cap"), "models/other.tla.ts": codeHash("models/other.tla.ts") },
    rate: { "code.ts#rate": codeHash("code.ts#rate"), "models/rate.tla.ts": codeHash("models/rate.tla.ts") },
  };
  expect(saved()).toBe(`${JSON.stringify(now, null, 2)}\n`);
});

test("records nothing for a model it can't compare", () => {
  const { save, saved } = driftFolder();
  save({ rate: { "code.ts#gone": "old" } });
  const before = saved();
  expect(() => modelDrift(["--compared", "rate"])).toThrow(
    "code.ts#gone does not exist. Point rate at the code that replaced it.",
  );
  expect(() => modelDrift(["--compared", "lamp"])).toThrow("models/copies.json has no entry for lamp.");
  driftFolder(1);
  write("code.ts", "export const gone = 1;");
  expect(() => modelDrift(["--compared", "rate"])).toThrow("Nothing was recorded, because the checker failed.");
  expect(saved()).toBe(before);
});

test("fails when only the model changes or the link is missing", () => {
  const { save } = driftFolder();
  save({ rate: { "code.ts#rate": codeHash("code.ts#rate"), "models/rate.tla.ts": codeHash("models/rate.tla.ts") } });
  write("models/rate.tla.ts", "let rate = 2;");
  modelDrift([]);
  expect(errors).toBe(`rate: models/rate.tla.ts changed\n\n${DRIFT_ADVICE}`);
  errors = "";
  save({});
  modelDrift([]);
  expect(errors).toBe(`rate: missing model or implementation link in models/copies.json\n\n${DRIFT_ADVICE}`);
});

test("checks React and Lean against their own runners before recording either comparison", () => {
  const { save, saved } = driftFolder();
  const proof = "scripts/fixtures/lean-demo/Eviction.lean";
  const timer = "models/react/Timer.tla";
  write(proof, "def rate := 1");
  write(timer, "Rate == 1");
  write("models/react/check.mjs", 'import {writeFileSync} from "node:fs"; writeFileSync("react-checked", "yes");');
  const pnpm = write("bin/pnpm", '#!/bin/sh\necho "$*" > args\nexit 1\n');
  chmodSync(pnpm, 0o755);
  vi.stubEnv("PATH", [join(folder, "bin"), process.env.PATH].join(delimiter));
  const names = ["react/Timer", "lean/Eviction"];
  save(Object.fromEntries(names.map((name) => [name, { "code.ts#rate": "old" }])));
  const before = saved();
  expect(() => modelDrift(["--compared", ...names])).toThrow("Nothing was recorded");
  expect(spawnSync).toHaveBeenLastCalledWith("pnpm", ["lean:check"], { stdio: "inherit" });
  expect(saved()).toBe(before);
  expect(readFileSync("react-checked", "utf8")).toBe("yes");
  expect(readFileSync("args", "utf8")).toBe("lean:check\n");
  expect(() => readFileSync("checked")).toThrow();
  write("bin/pnpm", "#!/bin/sh\nexit 0\n");
  modelDrift(["--compared", ...names]);
  expect(JSON.parse(saved())).toEqual({
    "react/Timer": { "code.ts#rate": codeHash("code.ts#rate"), [timer]: codeHash(timer) },
    "lean/Eviction": { "code.ts#rate": codeHash("code.ts#rate"), [proof]: codeHash(proof) },
  });
});
