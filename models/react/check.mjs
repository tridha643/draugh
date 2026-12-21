import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkModule,
  consumerVerdict,
  moduleIndex,
  moduleLibraries,
  stageProfile,
  tree,
  withScratch,
} from "@0no-co/react-tla";

const index = moduleIndex(tree);
const declaredPremises = {
  noReplayWindowWrites:
    "No sibling writes during mount. Network replies, user events and timers run after the synchronous effect replay.",
};

function check(name, guard, property, witness) {
  const source = readFileSync(new URL(`./${name}.tla`, import.meta.url), "utf8");
  withScratch("draugh-", (dir) => {
    function run(label, enabled, invariant) {
      const home = join(dir, label);
      const config = `SPECIFICATION Spec\nCONSTANT ${guard} = ${enabled}\nCHECK_DEADLOCK FALSE\nINVARIANT ${invariant}\n`;
      const file = stageProfile(home, name, source, config);
      const result = checkModule(`${name}.tla`, `${name}.cfg`, home, 1, moduleLibraries(tree, index, file));
      return { file, config, result };
    }

    const clean = run("clean", "TRUE", property);
    const fault = run("fault", "FALSE", property);
    const reached = run("witness", "TRUE", witness);
    const grade = consumerVerdict({
      pristine: clean.result,
      pristineConfig: clean.config,
      modelFiles: [clean.file],
      declaredPremises,
      properties: [property],
      faults: { [property]: fault.result },
      witnesses: [{ name: witness, run: reached.result }],
      projection: "every frame",
    });
    assert.ok(grade.pass, [grade.expected, clean.result.output, fault.result.output, reached.result.output].join("\n"));
    console.log(`${name}: ${property} checked at ${grade.states.distinct} states, fault and witness confirmed`);
  });
}

check("BoardLoad", "GuardLoad", "CurrentHistory", "NoReplayEdit");
check("ToastTimer", "RestartTimer", "TimerOwned", "NoReplayExpiry");
