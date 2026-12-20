import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";

const installer = new URL("install.sh", import.meta.url).pathname;

test.each(["SIGHUP", "SIGINT", "SIGTERM"])("an install stopped by %s under dash can run again", async (signal) => {
  const dir = mkdtempSync(join(tmpdir(), "draugh-install-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source", "draugh");
  const tools = join(dir, "tools");
  const building = join(dir, "building");
  for (const path of [join(source, "scripts"), tools]) mkdirSync(path, { recursive: true });
  writeFileSync(join(source, "scripts", "draugh"), "#!/bin/sh\n", { mode: 0o755 });
  const archive = join(dir, "draugh.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", join(dir, "source"), "draugh"]);
  const build = (body) => writeFileSync(join(tools, "pnpm"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${tools}:${process.env.PATH}`,
    DRAUGH_ARCHIVE: archive,
    DRAUGH_INSTALL_DIR: join(dir, "share", "draugh"),
    DRAUGH_BIN_DIR: join(dir, "bin"),
  };

  build(`: > "${building}"; sleep 30`);
  // Ctrl+C reaches the whole foreground process group.
  const install = spawn("dash", [installer], { env, stdio: "ignore", detached: true });
  const stopped = once(install, "exit");
  await vi.waitFor(() => expect(existsSync(building)).toBe(true), { timeout: 4000 });
  process.kill(-install.pid, signal);
  await stopped;
  expect(readdirSync(join(dir, "share"))).toEqual([]);

  build("exit 0");
  execFileSync("dash", [installer], { env, stdio: "pipe" });
  expect(existsSync(join(dir, "bin", "draugh"))).toBe(true);
});
