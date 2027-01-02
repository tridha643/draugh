import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { BoardId } from "../domain/workspace.ts";
import { relayService } from "../adapters/daemon/relay.ts";
import { usageError, type ParsedCli } from "./cli-args.ts";
import { envValue, type CliIo } from "./cli-context.ts";
import { PROJECT_ROOT } from "./project-root.ts";

const settings = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      base: Schema.String,
      board: Schema.NullOr(BoardId),
      folder: Schema.String,
      token: Schema.optionalKey(Schema.String),
    }),
  ),
);

const config = (home: string) => join(home, ".local", "state", "draugh", "relay.json");
export const installedRelay = (io: CliIo) => {
  try {
    const { base, board, folder, token } = settings(readFileSync(config(io.home), "utf8"));
    const values = new Map([
      ["url", base],
      ["folder", folder],
    ]);
    if (board) values.set("board", board);
    const cli: ParsedCli = { pos: ["connect"], values, booleans: new Set() };
    return { cli, io: { ...io, env: { ...io.env, DRAUGH_EXE_DEV_TOKEN: token } } };
  } catch {
    throw usageError("Cannot read private Hex relay settings. Run draugh relay install.");
  }
};

const service = (io: CliIo) =>
  relayService(process.platform, io.home, join(PROJECT_ROOT, "src/main.ts"), config(io.home));

export const installRelay = (io: CliIo, base: string, board: string | null, folder: string) => {
  const token = new URL(base).hostname.endsWith(".exe.xyz") ? envValue(io, "DRAUGH_EXE_DEV_TOKEN") : undefined;
  const result = service(io).install(JSON.stringify({ base, board, folder, token }));
  io.log(result);
  return 0;
};

export const manageRelay = (io: CliIo, action: string) => {
  if (action !== "status" && action !== "stop" && action !== "uninstall")
    throw usageError("Usage: draugh relay connect|install|status|held|stop|uninstall");
  io.log(service(io)[action]());
  return 0;
};
