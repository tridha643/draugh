import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

export const DAEMON_LABEL = "com.desk.daemon";

const xmlEscape = (str: string): string =>
  str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const renderArgs = (args: ReadonlyArray<string>): string =>
  args.map((arg) => `    <string>${xmlEscape(arg)}</string>`).join("\n");

const renderEnv = (entries: ReadonlyArray<readonly [string, string]>): string =>
  entries
    .map(([key, value]) => `    <key>${xmlEscape(key)}</key>\n    <string>${xmlEscape(value)}</string>`)
    .join("\n");

const pathEnv = (nodeBin: string): string => `${dirname(nodeBin)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;

interface DaemonPlistOptions {
  readonly nodeBin: string;
  readonly projectRoot: string;
  readonly logPath: string;
  /** Extra `DESK_*` settings read by `decodeDeskEnv`, e.g. `DESK_HOST` for the tailnet IP. */
  readonly env: ReadonlyArray<readonly [string, string]>;
}

/** Keep-alive LaunchAgent that runs `draugh serve` from the project root at login. */
export const buildDaemonPlist = (opts: DaemonPlistOptions): string => {
  const args = [opts.nodeBin, resolve(opts.projectRoot, "src/main.ts"), "serve"];
  const env: ReadonlyArray<readonly [string, string]> = [["PATH", pathEnv(opts.nodeBin)], ...opts.env];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${renderArgs(args)}
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(opts.projectRoot)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict>
${renderEnv(env)}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(opts.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(opts.logPath)}</string>
</dict>
</plist>
`;
};

export interface LaunchctlResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface LaunchdRuntime {
  readonly homeDir?: string;
  readonly uid?: number;
  readonly nodeBin?: string;
  readonly execLaunchctl?: (args: ReadonlyArray<string>) => LaunchctlResult;
}

const runLaunchctl = (args: ReadonlyArray<string>): LaunchctlResult => {
  try {
    const stdout = execFileSync("launchctl", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, output: stdout.trim() };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
};

interface Launchd {
  readonly domain: string;
  readonly service: string;
  readonly plistPath: string;
  readonly logPath: string;
  readonly launchctl: (args: ReadonlyArray<string>) => LaunchctlResult;
}

const launchdFor = (runtime: LaunchdRuntime): Launchd => {
  const uid = runtime.uid ?? process.getuid?.();
  if (uid === undefined) throw new Error("launchd daemons need a POSIX uid (macOS only).");
  const home = runtime.homeDir ?? homedir();
  return {
    domain: `gui/${uid}`,
    service: `gui/${uid}/${DAEMON_LABEL}`,
    plistPath: resolve(home, `Library/LaunchAgents/${DAEMON_LABEL}.plist`),
    logPath: resolve(home, `Library/Logs/${DAEMON_LABEL}.log`),
    launchctl: runtime.execLaunchctl ?? runLaunchctl,
  };
};

interface InstallDaemonOptions {
  readonly projectRoot: string;
  /** Bind host (loopback or the tailnet IP); omitted keeps `decodeDeskEnv`'s `127.0.0.1` default. */
  readonly host?: string;
  readonly port?: number;
  readonly sandboxPort?: number;
  readonly tailscaleLogins?: ReadonlySet<string>;
  readonly tailscaleServe?: boolean;
  readonly approvalOrigin?: string | undefined;
  readonly relayDir?: string | undefined;
  readonly runtime?: LaunchdRuntime;
}

const deskEnv = (opts: InstallDaemonOptions): ReadonlyArray<readonly [string, string]> =>
  Object.entries({
    DESK_HOST: opts.host,
    DESK_APPROVE_URL: opts.approvalOrigin,
    DRAUGH_RELAY_DIR: opts.relayDir,
    DESK_PORT: opts.port?.toString(),
    DESK_SANDBOX_PORT: opts.sandboxPort?.toString(),
    DESK_TAILSCALE_LOGINS: opts.tailscaleLogins?.size ? [...opts.tailscaleLogins].join(",") : undefined,
    DESK_TAILSCALE_SERVE: opts.tailscaleServe ? "1" : undefined,
  }).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const]));

/** Writes the LaunchAgent plist and (re)bootstraps it so the daemon starts now and at every login. */
export const installDaemon = (opts: InstallDaemonOptions): string => {
  const runtime = opts.runtime ?? {};
  const launchd = launchdFor(runtime);
  const plist = buildDaemonPlist({
    nodeBin: runtime.nodeBin ?? process.execPath,
    projectRoot: opts.projectRoot,
    logPath: launchd.logPath,
    env: deskEnv(opts),
  });
  mkdirSync(dirname(launchd.plistPath), { recursive: true });
  mkdirSync(dirname(launchd.logPath), { recursive: true });
  launchd.launchctl(["bootout", launchd.service]);
  writeFileSync(launchd.plistPath, plist, "utf8");
  const boot = launchd.launchctl(["bootstrap", launchd.domain, launchd.plistPath]);
  if (!boot.ok) throw new Error(`launchctl bootstrap failed: ${boot.output}`);
  return `Installed ${DAEMON_LABEL} -> ${launchd.plistPath}`;
};

const LOG_TAIL_LINES = 10;

const logTail = (logPath: string): ReadonlyArray<string> => {
  if (!existsSync(logPath)) return [];
  const tail = readFileSync(logPath, "utf8").trim().split(/\r?\n/).slice(-LOG_TAIL_LINES);
  return [`Log (${logPath}):`, ...tail.map((line) => `  ${line}`)];
};

export const daemonStatus = (runtime: LaunchdRuntime = {}): string => {
  const launchd = launchdFor(runtime);
  const loaded = launchd.launchctl(["print", launchd.service]).ok;
  return [
    `LaunchAgent: ${DAEMON_LABEL}`,
    `Plist: ${existsSync(launchd.plistPath) ? launchd.plistPath : "(not installed)"}`,
    `Status: ${loaded ? "loaded" : "not loaded"}`,
    ...logTail(launchd.logPath),
  ].join("\n");
};

/** Kills and relaunches the running daemon in place (`launchctl kickstart -k`). */
export const restartDaemon = (runtime: LaunchdRuntime = {}): string => {
  const launchd = launchdFor(runtime);
  if (!existsSync(launchd.plistPath)) throw new Error(`${DAEMON_LABEL} is not installed; run draugh daemon install.`);
  const kick = launchd.launchctl(["kickstart", "-k", launchd.service]);
  if (!kick.ok) throw new Error(`launchctl kickstart failed: ${kick.output}`);
  return `Restarted ${DAEMON_LABEL}`;
};

export const uninstallDaemon = (runtime: LaunchdRuntime = {}): string => {
  const launchd = launchdFor(runtime);
  launchd.launchctl(["bootout", launchd.service]);
  if (!existsSync(launchd.plistPath)) return `${DAEMON_LABEL} was not installed.`;
  unlinkSync(launchd.plistPath);
  return `Unloaded and removed ${launchd.plistPath}`;
};
