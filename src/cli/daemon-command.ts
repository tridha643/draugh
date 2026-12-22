import { daemonStatus, installDaemon, restartDaemon, uninstallDaemon } from "../adapters/daemon/launchd.ts";
import { type LocalCtx, envValue } from "./cli-context.ts";
import { PROJECT_ROOT } from "./project-root.ts";
import { usageError } from "./cli-args.ts";

const DAEMON_SUBCOMMANDS: ReadonlyMap<string, (ctx: LocalCtx) => string> = new Map([
  [
    "install",
    ({ env, io }: LocalCtx) =>
      installDaemon({
        projectRoot: PROJECT_ROOT,
        host: env.host,
        port: env.port,
        sandboxPort: env.sandboxPort,
        tailscaleLogins: new Set(env.tailscaleLogins.keys()),
        approvalOrigin: env.approvalOrigin,
        tailscaleServe: env.tailscaleServe,
        runtime: io.launchd,
        relayDir: envValue(io, "DRAUGH_RELAY_DIR"),
      }),
  ],
  ["status", ({ io }: LocalCtx) => daemonStatus(io.launchd)],
  ["restart", ({ io }: LocalCtx) => restartDaemon(io.launchd)],
  ["uninstall", ({ io }: LocalCtx) => uninstallDaemon(io.launchd)],
]);

export const manageDaemon = async (ctx: LocalCtx): Promise<number> => {
  const run = DAEMON_SUBCOMMANDS.get(ctx.cli.pos[0] ?? "");
  if (run === undefined) throw usageError("Usage: draugh daemon install|status|restart|uninstall");
  ctx.io.log(run(ctx));
  return 0;
};
