import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { installStopHook } from "./hook.ts";

const COMMAND = '"/usr/bin/node" "/opt/draugh/src/main.ts" trace-sync --hook';
const ENTRY = { hooks: [{ type: "command", command: COMMAND }] };
const install = (settings: unknown) => Option.getOrNull(installStopHook(settings, COMMAND));

describe("domain/hook installStopHook", () => {
  it("adds the Stop hook to empty settings", () => {
    expect(install({})).toEqual({ settings: { hooks: { Stop: [ENTRY] } }, status: "installed" });
    expect(install({ hooks: {} })).toEqual({ settings: { hooks: { Stop: [ENTRY] } }, status: "installed" });
  });

  it("keeps every other setting, hook event, and Stop hook", () => {
    const other = { matcher: "", hooks: [{ type: "command", command: "say done" }] };
    const settings = { model: "opus", hooks: { PreToolUse: [other], Stop: [other, { hooks: [] }, "odd"] } };
    expect(install(settings)).toEqual({
      settings: { model: "opus", hooks: { PreToolUse: [other], Stop: [other, { hooks: [] }, "odd", ENTRY] } },
      status: "installed",
    });
  });

  it("reports already-installed when any Stop hook runs trace-sync --hook, from any path", () => {
    const other = { hooks: [{ type: "command", command: "say done" }] };
    const mine = {
      hooks: [
        { type: "command", command: "say done" },
        { type: "command", command: "x trace-sync --hook" },
      ],
    };
    const settings = { model: "opus", hooks: { Stop: [other, mine] } };
    expect(install(settings)).toEqual({ settings, status: "already-installed" });
  });

  it("refuses settings it cannot merge into", () => {
    const bad = [null, "text", 7, [], { hooks: [] }, { hooks: "x" }, { hooks: { Stop: {} } }, { hooks: { Stop: "x" } }];
    expect(bad.map(install)).toEqual(bad.map(() => null));
  });
});
