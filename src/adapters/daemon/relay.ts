import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { xmlEscape } from "./launchd.ts";

const label = "sh.draugh.hex";
const unit = "draugh-hex.service";

const run = (file: string, ...args: string[]) => execFileSync(file, args, { stdio: "pipe" }).toString().trim();

const running = (check: () => boolean) => {
  try {
    return check();
  } catch {
    return false;
  }
};

const write = (file: string, data: string, protect?: (path: string) => void) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  closeSync(openSync(temp, "wx", 0o600));
  try {
    protect?.(temp);
    writeFileSync(temp, data);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
};

const systemdArg = (path: string) => JSON.stringify(path.replaceAll("%", "%%").replaceAll("$", "$$$$"));

const linux = (home: string, main: string) => {
  const file = join(home, ".config/systemd/user", unit);
  const ctl = (...args: string[]) => run("systemctl", "--user", ...args);
  return {
    active: () => running(() => ctl("is-active", unit) === "active"),
    stop() {
      ctl("stop", unit);
    },
    install() {
      write(
        file,
        `[Unit]
Description=Draugh Hex relay
[Service]
ExecStart=${systemdArg(process.execPath)} ${systemdArg(main)} relay run
Restart=on-failure
RestartSec=5
UMask=0077
[Install]
WantedBy=default.target
`,
      );
      ctl("daemon-reload");
      ctl("enable", unit);
      ctl("restart", unit);
    },
    remove() {
      ctl("disable", "--now", unit);
      rmSync(file, { force: true });
      ctl("daemon-reload");
    },
  };
};

const mac = (home: string, main: string) => {
  const file = join(home, "Library/LaunchAgents", label + ".plist");
  const domain = `gui/${process.getuid!()}`;
  const service = domain + "/" + label;
  const loaded = () => running(() => Boolean(run("launchctl", "print", service)));
  const stop = () => {
    if (loaded()) run("launchctl", "bootout", service);
  };
  return {
    active: () => running(() => run("launchctl", "print", service).includes("state = running")),
    stop,
    install() {
      stop();
      write(
        file,
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xmlEscape(process.execPath)}</string><string>${xmlEscape(main)}</string><string>relay</string><string>run</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>`,
      );
      run("launchctl", "bootstrap", domain, file);
    },
    remove() {
      stop();
      rmSync(file, { force: true });
    },
  };
};

const windows = (main: string) => {
  const ps = (script: string) =>
    run(
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference='Stop'
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
$name='Draugh-Hex-'+$me.User.Value
${script}`,
    );
  const escape = (s: string) => s.replaceAll("'", "''");
  return {
    active: () => running(() => ps("(Get-ScheduledTask -TaskName $name).State") === "Running"),
    stop() {
      ps("Stop-ScheduledTask -TaskName $name");
    },
    protect(file: string) {
      ps(`$acl=New-Object Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($me.User)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me.User,'FullControl','Allow'))
Set-Acl -LiteralPath '${escape(file)}' -AclObject $acl`);
    },
    install() {
      ps(`$action=New-ScheduledTaskAction -Execute '${escape(process.execPath)}' -Argument '"${escape(main)}" relay run'
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $me.Name
$principal=New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive
$settings=New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Stop-ScheduledTask
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force
Start-ScheduledTask -TaskName $name`);
    },
    remove() {
      ps(`Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Stop-ScheduledTask
Unregister-ScheduledTask -TaskName $name -Confirm:$false`);
    },
  };
};

interface LoginService {
  active(): boolean;
  stop(): void;
  install(): void;
  remove(): void;
  protect?(path: string): void;
}

const nativeService = (platform: NodeJS.Platform, home: string, main: string): LoginService => {
  switch (platform) {
    case "linux":
      return linux(home, main);
    case "darwin":
      return mac(home, main);
    case "win32":
      return windows(main);
    default:
      throw new Error("Unsupported Hex relay platform");
  }
};

export const relayService = (platform: NodeJS.Platform, home: string, main: string, config: string) => {
  const service = nativeService(platform, home, main);
  return {
    install(data: string) {
      const previous = existsSync(config) ? readFileSync(config, "utf8") : null;
      write(config, data, service.protect);
      try {
        service.install();
      } catch (error) {
        if (previous === null) rmSync(config, { force: true });
        else write(config, previous, service.protect);
        throw error;
      }
      return "Installed Hex relay. It starts at login.";
    },
    status: () => (!existsSync(config) ? "Not installed" : service.active() ? "Running" : "Stopped"),
    stop() {
      service.stop();
      return "Stopped until next login";
    },
    uninstall() {
      try {
        service.remove();
      } finally {
        rmSync(config, { force: true });
      }
      return "Uninstalled Hex relay and removed its credentials";
    },
  };
};
