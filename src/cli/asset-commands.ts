import { readFileSync } from "node:fs";
import { assetAddress } from "../domain/assets.ts";
import { assetExtensionForMime, assetMimeForFilename } from "../domain/limits.ts";
import { type ParsedCli, usageError } from "./cli-args.ts";
import { type BoardCtx, printJson, type LocalCtx, remoteBase, type CliCommands } from "./cli-context.ts";
import { withBoard } from "./board-target.ts";

const assetTypeOf = (cli: ParsedCli, file: string): string =>
  cli.values.get("type") ?? assetMimeForFilename(file) ?? "";

const requireFile = (cli: ParsedCli, usage: string): string => {
  const file = cli.pos[0];
  if (file === undefined) throw usageError(usage);
  return file;
};

const upload = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const file = requireFile(cli, "Usage: draugh upload <file> [--type mime]");
  return printJson(io, await client.uploadAsset({ contentType: assetTypeOf(cli, file), bytes: readFileSync(file) }));
};

const assetUrl = async (ctx: LocalCtx): Promise<number> => {
  const file = requireFile(ctx.cli, "Usage: draugh asset-url <file> [--type mime]");
  const contentType = assetTypeOf(ctx.cli, file);
  const ext = assetExtensionForMime(contentType);
  if (ext === null) throw usageError(`unsupported asset type '${contentType}'; pass --type <mime>`);
  const { id, name, sha256 } = assetAddress(readFileSync(file), ext);
  return printJson(ctx.io, { id, url: `${remoteBase(ctx) ?? ""}/a/${name}`, sha256 });
};

export const ASSET_COMMANDS: CliCommands = [
  ["asset-url", assetUrl],
  ["upload", withBoard(upload)],
];
