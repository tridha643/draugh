import { readdirSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { relayService } from "../adapters/daemon/relay.ts";
import { startCli } from "../main.ts";

let home: string;
let config: string;
const token = "fake-vm-secret";
const main = "/home/O'Neil & Test/$user 50%/main.ts";
const read = (name: string) => readFileSync(join(home, name), "utf8");
const commands = () => read("commands").split("\0").filter(Boolean);
const report = (state: string) => writeFileSync(join(home, "state"), state);
const log = vi.fn();
const error = vi.fn();
const url = "https://sample.exe.xyz";
const install = ["install", "--url", url, "--folder"];
const relay = (...args: string[]) =>
  startCli(["relay", ...args], { home, log, error, env: { DRAUGH_EXE_DEV_TOKEN: token } });
beforeEach(() => {
  vi.resetAllMocks();
  home = mkdtempSync(join(tmpdir(), "relay-service-"));
  config = join(home, ".local/state/draugh/relay.json");
  vi.stubEnv("PATH", home);
  for (const bin of ["launchctl", "systemctl", "powershell.exe"]) {
    writeFileSync(
      join(home, bin),
      `#!/bin/sh
printf '%s\\0' "${bin} $*" >> "${home}/commands"
state=$(/bin/cat "${home}/state")
if [ "$state" = removed ]; then /bin/rm -f "${config}"; exit 1; fi
if [ "$state" = failure ]; then exit 1; fi
echo "$state"
`,
      { mode: 0o700 },
    );
  }
  report("");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("keeps credentials in a private file and runs from the saved settings after a login", async () => {
  expect(await relay("status")).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Not installed");
  expect(await relay(...install, home, "--board", "demo")).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Installed Hex relay. It starts at login.");
  expect(
    read(
      process.platform === "darwin"
        ? "Library/LaunchAgents/sh.draugh.hex.plist"
        : ".config/systemd/user/draugh-hex.service",
    ),
  ).toContain("/src/main.ts");
  expect(statSync(config).mode & 0o777).toBe(0o600);
  expect(statSync(join(home, ".local/state/draugh")).mode & 0o777).toBe(0o700);
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ base: url, board: "demo", folder: home, token });
  const abort = new AbortController();
  const calls: string[] = [];
  const code = await startCli(["relay", "run"], {
    home,
    env: {},
    signal: abort.signal,
    log,
    error,
    fetchImpl: async (input, init) => {
      calls.push(input + " " + new Headers(init?.headers).get("X-Exedev-Authorization"));
      return Response.json({ boards: [{ id: "demo", name: "Demo", settled: false }] });
    },
    wait: async () => abort.abort(),
  });
  expect(code).toBe(0);
  expect(calls).toEqual([url + "/v1/workspace Bearer " + token]);
  expect(log).toHaveBeenCalledWith("Watching " + home + " for Demo · Draugh (demo)");
  report(process.platform === "darwin" ? "state = running" : "active");
  expect(await relay("status")).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Running");
  expect(await relay("stop")).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Stopped until next login");
  expect(await relay("uninstall")).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Uninstalled Hex relay and removed its credentials");
  expect(existsSync(config)).toBe(false);
  expect(error).not.toHaveBeenCalled();
  expect(JSON.stringify([log.mock.calls, commands()])).not.toContain(token);
});

it("omits an unrelated VM credential and redacts corrupt config errors", async () => {
  expect(await relay("install", "--url", "https://example.org", "--folder", home)).toBe(0);
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ base: "https://example.org", folder: home, board: null });
  writeFileSync(config, token);
  expect(await relay("run")).toBe(1);
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining("Cannot read private Hex relay settings. Run draugh relay install."),
  );
  expect(JSON.stringify(error.mock.calls)).not.toContain(token);
  expect(await relay("install", "--folder", home, "--url", "http://example.org")).toBe(1);
});

it("registers a Linux login unit, restarts it after a crash and removes it", () => {
  const service = relayService("linux", home, main, config);
  service.install(token);
  const path = ".config/systemd/user/draugh-hex.service";
  const unit = read(path);
  expect(unit).toContain(`ExecStart="${process.execPath}" "/home/O'Neil & Test/$$user 50%%/main.ts" relay run`);
  expect(unit).toContain("Restart=on-failure\nRestartSec=5\nUMask=0077");
  expect(unit).toContain("WantedBy=default.target");
  expect(unit).not.toContain(token);
  expect(service.status()).toBe("Stopped");
  report("failure");
  expect(service.status()).toBe("Stopped");
  report("");
  service.stop();
  service.uninstall();
  expect(commands()).toEqual(
    [
      "daemon-reload",
      "enable draugh-hex.service",
      "restart draugh-hex.service",
      "is-active draugh-hex.service",
      "is-active draugh-hex.service",
      "stop draugh-hex.service",
      "disable --now draugh-hex.service",
      "daemon-reload",
    ].map((a) => "systemctl --user " + a),
  );
  expect(existsSync(join(home, path))).toBe(false);
  expect(() => relayService("aix", home, main, config)).toThrow("Unsupported Hex relay platform");
});

it("bootstraps a private macOS agent and unloads it before replacement", () => {
  const service = relayService("darwin", home, main, config);
  const path = "Library/LaunchAgents/sh.draugh.hex.plist";
  const domain = "gui/" + process.getuid!();
  service.install(token);
  const plist = read(path);
  expect(plist).toContain("<string>sh.draugh.hex</string>");
  expect(plist).toContain(
    `<string>${process.execPath}</string><string>/home/O&apos;Neil &amp; Test/$user 50%/main.ts</string><string>relay</string><string>run</string>`,
  );
  expect(plist).toContain("<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>");
  expect(plist).not.toContain(token);
  expect(commands()).toEqual([
    "launchctl print " + domain + "/sh.draugh.hex",
    "launchctl bootstrap " + domain + " " + join(home, path),
  ]);
  expect(service.status()).toBe("Stopped");
  report("state = running");
  expect(service.status()).toBe("Running");
  expect(commands().at(-1)).toBe("launchctl print " + domain + "/sh.draugh.hex");
  service.stop();
  service.install(token);
  service.uninstall();
  expect(commands().filter((c) => c === "launchctl bootout " + domain + "/sh.draugh.hex")).toHaveLength(3);
  expect(existsSync(join(home, path))).toBe(false);
});

it("locks the Windows settings to the current user before writing and registers a per-user login task", () => {
  const service = relayService("win32", home, main, config);
  service.install(token);
  expect(readFileSync(config, "utf8")).toBe(token);
  expect(commands()[0]).toContain("Set-Acl -LiteralPath '" + config + ".");
  expect(commands()[0]).toContain("SetAccessRuleProtection($true,$false)");
  expect(commands()[0]).toContain("::new($me.User,'FullControl','Allow')");
  expect(commands()[1]).toContain(
    `-Execute '${process.execPath}' -Argument '"/home/O''Neil & Test/$user 50%/main.ts" relay run'`,
  );
  expect(commands()[1]).toContain("-AtLogOn -User $me.Name");
  expect(commands()[1]).toContain("-LogonType Interactive");
  expect(commands()[1]).toContain("-RestartCount 999");
  expect(commands()[1]).toContain("Start-ScheduledTask -TaskName $name");
  expect(service.status()).toBe("Stopped");
  expect(commands().at(-1)).toContain("(Get-ScheduledTask -TaskName $name).State");
  report("Running");
  expect(service.status()).toBe("Running");
  service.stop();
  expect(commands().at(-1)).toContain("Stop-ScheduledTask -TaskName $name");
  service.uninstall();
  expect(commands().at(-1)).toContain("Unregister-ScheduledTask -TaskName $name");
  expect(commands().join(" ")).not.toContain(token);
  expect(commands().every((c) => c.startsWith("powershell.exe -NoProfile -NonInteractive -Command "))).toBe(true);
});

it("removes credentials after a failed first install and restores the previous settings after a failed update", () => {
  const service = relayService("linux", home, main, config);
  report("removed");
  expect(() => service.install(token)).toThrow("systemctl --user daemon-reload");
  report("failure");
  expect(() => service.install(token)).toThrow();
  expect(existsSync(config)).toBe(false);
  report("");
  service.install(token);
  report("failure");
  expect(() => service.install("replacement")).toThrow();
  expect(readFileSync(config, "utf8")).toBe(token);
  expect(() => service.uninstall()).toThrow();
  expect(existsSync(config)).toBe(false);
});

it("removes the private temporary file if ACL setup fails and tolerates missing service files", () => {
  const service = relayService("win32", home, main, config);
  report("failure");
  expect(() => service.install(token)).toThrow();
  expect(readdirSync(dirname(config))).toEqual([]);
  report("");
  for (const platform of ["linux", "darwin"] as const) {
    const s = relayService(platform, home, main, config);
    expect(s.uninstall()).toContain("Uninstalled");
  }
});

it("runs automatic routing without a Board flag and keeps run private to the relay command", async () => {
  expect(await startCli(["help", "run"], { home, log, error })).toBe(0);
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining("Usage: draugh"));
  expect(await relay("r", "un")).toBe(1);
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("Usage: draugh relay"));
  expect(await relay(...install, home)).toBe(0);
  const abort = new AbortController();
  expect(
    await startCli(["relay", "run"], { home, log, error, signal: abort.signal, wait: async () => abort.abort() }),
  ).toBe(0);
  expect(log).toHaveBeenLastCalledWith("Watching " + home + " for accessible Draugh Boards");
});
