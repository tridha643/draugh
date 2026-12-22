import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Schema } from "effect";
import { InstanceId, parseInstanceId } from "../../domain/board-ids.ts";

const execFileAsync = promisify(execFile);

export const WHOIS_CACHE_TTL_MS = 30 * 1000;

const WhoisPayload = Schema.Struct({
  Node: Schema.optional(
    Schema.Struct({
      Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      ComputedName: Schema.optional(Schema.String),
      Hostinfo: Schema.optional(Schema.Struct({ Hostname: Schema.optional(Schema.String) })),
    }),
  ),
  UserProfile: Schema.optional(Schema.Struct({ LoginName: Schema.optional(Schema.String) })),
});
export type WhoisPayload = typeof WhoisPayload.Type;

export type CommandRunner = (file: string, args: ReadonlyArray<string>) => Promise<string>;

export const defaultRunner: CommandRunner = async (file, args) => (await execFileAsync(file, [...args])).stdout;

const slug = (raw: string, max: number): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, max);

const nodeNameOf = (node: WhoisPayload["Node"]): string => node?.ComputedName ?? node?.Hostinfo?.Hostname ?? "tailnet";

export const instanceFromWhois = (payload: WhoisPayload): InstanceId | null => {
  const login = payload.UserProfile?.LoginName ?? "";
  if (login === "tagged-devices" || payload.Node?.Tags?.length) return null;
  const [user = ""] = login.split("@");
  const [host = ""] = nodeNameOf(payload.Node).split(".");
  return parseInstanceId(`${slug(user, 32)}@${slug(host, 64)}`);
};

export const decodeWhois = Schema.decodeUnknownOption(Schema.fromJsonString(WhoisPayload));

export const normalizeIp = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
