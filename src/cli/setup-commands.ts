import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { fetchDesignGuide } from "../adapters/http/client.ts";
import { httpOptions } from "./board-target.ts";
import { AGENT_SETUP_MARKDOWN, withOrigin } from "../domain/api.ts";
import {
  type RuntimeCtx,
  CLI_CALLER,
  printJson,
  type LocalCtx,
  remoteBase,
  originOf,
  remoteUrl,
  cliSetting,
  type CliCommands,
} from "./cli-context.ts";
import { PROJECT_ROOT } from "./project-root.ts";
import { requestJson } from "./request-json.ts";
import { withRuntime } from "./desk-runtime.ts";

const guide = async (ctx: LocalCtx): Promise<number> => {
  const url = remoteUrl(ctx);
  if (url === null)
    return withRuntime(async ({ io, handlers }) => {
      io.log((await handlers.designGuide(CLI_CALLER)).markdown);
      return 0;
    })(ctx);
  ctx.io.log(await fetchDesignGuide(httpOptions(ctx, url, null)));
  return 0;
};

const migrate = async ({ io, workspace }: RuntimeCtx): Promise<number> => {
  const { boards } = await workspace.view(CLI_CALLER);
  return printJson(io, { boards: boards.map(({ id, cardCount }) => ({ id, cardCount })) });
};

const sendTestCard = async ({ io, handlers }: RuntimeCtx): Promise<number> =>
  printJson(io, await handlers.sendTestCard(CLI_CALLER));

const setup = async (ctx: LocalCtx): Promise<number> => {
  ctx.io.log(withOrigin(AGENT_SETUP_MARKDOWN, remoteBase(ctx) ?? originOf(ctx.env.host, ctx.env.port)));
  return 0;
};

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const Health = Schema.Struct({ status: Schema.String, seq: Schema.Number });

const version = async (ctx: LocalCtx): Promise<number> => {
  const pkg = Schema.decodeUnknownSync(PackageJson)(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8"));
  ctx.io.log(`draugh ${pkg.version}`);
  const url = remoteUrl(ctx);
  if (url === null) return 0;
  const health = await requestJson(
    ctx.io,
    Health,
    `${url.replace(/\/+$/, "")}/health`,
    undefined,
    cliSetting(ctx, "token", "DRAUGH_TOKEN") ?? undefined,
  );
  ctx.io.log(`server ${url} ${health.status} · seq ${health.seq}`);
  return 0;
};

export const SETUP_COMMANDS: CliCommands = [
  ["setup", setup],
  ["version", version],
  ["--version", version],
  ["migrate", withRuntime(migrate)],
  ["test", withRuntime(sendTestCard)],
  ["guide", guide],
];
