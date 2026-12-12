import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DAEMON_LABEL,
  buildDaemonPlist,
  daemonStatus,
  installDaemon,
  restartDaemon,
  uninstallDaemon,
  type LaunchctlResult,
  type LaunchdRuntime,
} from "./launchd.ts";

/** Real filesystem under a temp HOME; launchctl answers come from `answers` and every call is recorded. */
const sandbox = (answers: Partial<Record<string, LaunchctlResult>> = {}) => {
  const homeDir = mkdtempSync(join(tmpdir(), "desk-launchd-"));
  const calls: Array<ReadonlyArray<string>> = [];
  const runtime: LaunchdRuntime = {
    homeDir,
    uid: 501,
    nodeBin: "/opt/node/bin/node",
    execLaunchctl: (args) => {
      calls.push(args);
      return answers[args[0] ?? ""] ?? { ok: true, output: "" };
    },
  };
  const plistPath = join(homeDir, "Library/LaunchAgents/com.desk.daemon.plist");
  const logPath = join(homeDir, "Library/Logs/com.desk.daemon.log");
  return { homeDir, calls, runtime, plistPath, logPath };
};

it("preserves owner and trusted Serve settings across login", () => {
  const { runtime, plistPath } = sandbox();
  installDaemon({
    projectRoot: "/tmp/desk",
    runtime,
    tailscaleLogins: new Set(["a@org", "b@org"]),
    tailscaleServe: true,
  });
  const plist = readFileSync(plistPath, "utf8");
  expect(plist).toContain("<key>DESK_TAILSCALE_LOGINS</key>");
  expect(plist).toContain("a@org,b@org");
  installDaemon({ projectRoot: "/tmp/desk", runtime, tailscaleLogins: new Set(), tailscaleServe: false });
  expect(readFileSync(plistPath, "utf8")).not.toContain("DESK_TAILSCALE");
  expect(plist).toMatch(/DESK_TAILSCALE_SERVE<.key>\s*<string>1<.string>/);
});
describe("adapters/daemon/launchd buildDaemonPlist", () => {
  it("renders a keep-alive desk serve agent with escaped paths and env", () => {
    const plist = buildDaemonPlist({
      nodeBin: "/opt/node/bin/node",
      projectRoot: "/Users/tri/R&D/desk",
      logPath: "/Users/tri/Library/Logs/com.desk.daemon.log",
      env: [["DESK_HOST", "100.64.0.1"]],
    });
    expect(plist).toContain(`<string>${DAEMON_LABEL}</string>`);
    expect(plist).toContain(
      "<string>/opt/node/bin/node</string>\n    <string>/Users/tri/R&amp;D/desk/src/main.ts</string>\n    <string>serve</string>",
    );
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>PATH</key>\n    <string>/opt/node/bin:/opt/homebrew/bin:");
    expect(plist).toContain("<key>DESK_HOST</key>\n    <string>100.64.0.1</string>");
    expect(plist).toContain("<string>/Users/tri/Library/Logs/com.desk.daemon.log</string>");
  });
});

describe("adapters/daemon/launchd lifecycle", () => {
  it("installs the plist, bootstraps it, and passes only the given DESK_* settings", () => {
    const { calls, runtime, plistPath } = sandbox();
    const message = installDaemon({ projectRoot: "/repo/desk", port: 4242, sandboxPort: 4243, runtime });
    expect(message).toBe(`Installed ${DAEMON_LABEL} -> ${plistPath}`);
    expect(calls).toEqual([
      ["bootout", "gui/501/com.desk.daemon"],
      ["bootstrap", "gui/501", plistPath],
    ]);
    const plist = readFileSync(plistPath, "utf8");
    expect(plist).toContain("<key>DESK_PORT</key>\n    <string>4242</string>");
    expect(plist).toContain("<key>DESK_SANDBOX_PORT</key>\n    <string>4243</string>");
    expect(plist).not.toContain("DESK_HOST");
  });

  it("throws when launchctl bootstrap fails", () => {
    const { runtime } = sandbox({ bootstrap: { ok: false, output: "Bootstrap failed: 5" } });
    expect(() => installDaemon({ projectRoot: "/repo/desk", runtime })).toThrow(
      "launchctl bootstrap failed: Bootstrap failed: 5",
    );
  });

  it("reports status before and after install, with the log tail", () => {
    const missing = sandbox({ print: { ok: false, output: "" } });
    expect(daemonStatus(missing.runtime)).toBe(
      `LaunchAgent: ${DAEMON_LABEL}\nPlist: (not installed)\nStatus: not loaded`,
    );

    const installed = sandbox();
    installDaemon({ projectRoot: "/repo/desk", runtime: installed.runtime });
    mkdirSync(join(installed.homeDir, "Library/Logs"), { recursive: true });
    writeFileSync(installed.logPath, Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n"));
    const status = daemonStatus(installed.runtime).split("\n");
    expect(status.slice(0, 4)).toEqual([
      `LaunchAgent: ${DAEMON_LABEL}`,
      `Plist: ${installed.plistPath}`,
      "Status: loaded",
      `Log (${installed.logPath}):`,
    ]);
    expect(status.slice(4)).toEqual(Array.from({ length: 10 }, (_, i) => `  line ${i + 3}`));
  });

  it("restarts an installed daemon with kickstart -k and refuses otherwise", () => {
    const fresh = sandbox();
    expect(() => restartDaemon(fresh.runtime)).toThrow(`${DAEMON_LABEL} is not installed`);

    const installed = sandbox();
    installDaemon({ projectRoot: "/repo/desk", runtime: installed.runtime });
    expect(restartDaemon(installed.runtime)).toBe(`Restarted ${DAEMON_LABEL}`);
    expect(installed.calls.at(-1)).toEqual(["kickstart", "-k", "gui/501/com.desk.daemon"]);

    const failing = sandbox({ kickstart: { ok: false, output: "No such process" } });
    installDaemon({ projectRoot: "/repo/desk", runtime: failing.runtime });
    expect(() => restartDaemon(failing.runtime)).toThrow("launchctl kickstart failed: No such process");
  });

  it("uninstalls by booting out and removing the plist", () => {
    const { calls, runtime, plistPath } = sandbox();
    installDaemon({ projectRoot: "/repo/desk", runtime });
    expect(uninstallDaemon(runtime)).toBe(`Unloaded and removed ${plistPath}`);
    expect(existsSync(plistPath)).toBe(false);
    expect(calls.at(-1)).toEqual(["bootout", "gui/501/com.desk.daemon"]);
    expect(uninstallDaemon(runtime)).toBe(`${DAEMON_LABEL} was not installed.`);
  });
});
