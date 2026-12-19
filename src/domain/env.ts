import { isIPv4, isIPv6 } from "node:net";
import { resolve } from "node:path";
import { Schema } from "effect";

const Port = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
);

const WILDCARD_HOSTS: ReadonlySet<string> = new Set(["0.0.0.0", "::", "[::]"]);

/** Draugh binds loopback + tailnet only; wildcard binds would expose the board to every interface. */
const BindHost = Schema.String.pipe(
  Schema.check(Schema.makeFilter((host: string) => !WILDCARD_HOSTS.has(host.trim()) || "refusing wildcard bind host")),
);

const RawEnvSchema = Schema.Struct({
  DESK_HOST: Schema.optional(BindHost),
  DESK_PORT: Schema.optional(Port),
  DESK_SANDBOX_PORT: Schema.optional(Port),
  DESK_BOARD_DIR: Schema.optional(Schema.String),
  DESK_TAILNET_ONLY: Schema.optional(Schema.Literals(["true", "false", "1", "0"])),
  DESK_WEB_DIST_DIR: Schema.optional(Schema.String),
  DESK_X_PROFILE_DIR: Schema.optional(Schema.String),
  DESK_WEBHOOK_ALLOWED_HOSTS: Schema.optional(Schema.String),
  DESK_PUBLIC_READ: Schema.optional(Schema.Literals(["off", "board", "full"])),
  DESK_BASE_PATH: Schema.optional(Schema.String),
  DESK_TRUST_PROXY: Schema.optional(Schema.Literals(["true", "false", "1", "0"])),
  DESK_TAILSCALE_LOGINS: Schema.optional(Schema.String),
  DESK_TAILSCALE_SERVE: Schema.optional(Schema.Literals(["true", "false", "1", "0"])),
  DESK_EXE_DEV_EMAILS: Schema.optional(Schema.String),
  DESK_ALLOWED_ORIGINS: Schema.optional(Schema.String),
});

/**
 * Unauthenticated `GET` access: `off` (default) answers `401`; `board` serves board, card, asset, permalink,
 * and live-stream reads; `full` serves every `read`-scope `GET`. Writes stay gated in every mode.
 */
export type PublicReadMode = "off" | "board" | "full";

/** The x-bookmarks signed-in Chromium profile, used when `DESK_X_PROFILE_DIR` is unset and it exists. */
export const DEFAULT_X_PROFILE_DIR = "/Users/composio/x-bookmarks/data/browser-profile";

export interface DeskEnv {
  readonly host: string;
  readonly port: number;
  readonly sandboxPort: number;
  readonly boardDir: string;
  readonly tailnetOnly: boolean;
  readonly webDistDir: string;
  /** Signed-in Chromium profile for 2x X.com shots; `null` disables them. */
  readonly xProfileDir: string | null;
  /** External HTTPS webhook hosts (Grok Bot, Cursor routines) from the comma-separated `DESK_WEBHOOK_ALLOWED_HOSTS`. */
  readonly webhookAllowedHosts: ReadonlySet<string>;
  readonly publicRead: PublicReadMode;
  /** Public path prefix (`/draugh`) for deployments mounted below an origin root; `""` at the root. */
  readonly basePath: string;
  /** Whether to trust `X-Forwarded-Proto` / `X-Forwarded-Host` from a reverse proxy (default `false`, or `true` on exe.dev). */
  readonly trustProxy: boolean;
  readonly tailscaleLogins: ReadonlySet<string>;
  readonly tailscaleServe: boolean;
  /** exe.dev accounts allowed human access; non-empty trusts the `X-ExeDev-Email` its HTTPS proxy sets. */
  readonly exeDevEmails: ReadonlySet<string>;
  /** Additional origins allowed to embed `/s/:id` cards and open cross-origin streams/WebSockets. */
  readonly allowedOrigins: ReadonlyArray<string>;
}

const hostList = (raw: string | undefined): ReadonlySet<string> =>
  new Set(
    (raw ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== ""),
  );

const originList = (raw: string | undefined): ReadonlyArray<string> => {
  if (raw === undefined) return [];
  return [
    ...new Set(
      raw
        .split(",")
        .map((entry) => URL.parse(entry.trim()))
        .filter((url): url is URL => url !== null && (url.protocol === "http:" || url.protocol === "https:"))
        .map((url) => url.origin),
    ),
  ];
};

/** `draugh/`, `/draugh/`, and `/draugh` all become `/draugh`; empty and `/` become `""`. */
export const normalizeBasePath = (raw: string | undefined): string => {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

/** An empty `DESK_X_PROFILE_DIR` opts out; unset falls back to the x-bookmarks profile when it exists. */
const xProfileDirOf = (raw: string | undefined, projectRoot: string, exists: (path: string) => boolean) => {
  if (raw === undefined) return exists(DEFAULT_X_PROFILE_DIR) ? DEFAULT_X_PROFILE_DIR : null;
  return raw.trim() === "" ? null : resolve(projectRoot, raw);
};

const boolFlag = (raw: string | undefined, fallback: boolean): boolean =>
  raw === undefined ? fallback : raw === "true" || raw === "1";

export const decodeDeskEnv = (
  raw: Record<string, string | undefined>,
  projectRoot: string,
  exists: (path: string) => boolean = () => false,
): DeskEnv => {
  const parsed = Schema.decodeUnknownSync(RawEnvSchema)(raw);
  const tailscaleServe = boolFlag(parsed.DESK_TAILSCALE_SERVE, false);
  const exeDevEmails = hostList(parsed.DESK_EXE_DEV_EMAILS);
  if (tailscaleServe && exeDevEmails.size)
    throw new Error("set DESK_TAILSCALE_SERVE or DESK_EXE_DEV_EMAILS, not both: each trusts a different proxy header");
  return {
    host: parsed.DESK_HOST?.trim() ?? "127.0.0.1",
    port: parsed.DESK_PORT ?? 4242,
    sandboxPort: parsed.DESK_SANDBOX_PORT ?? 4243,
    boardDir: resolve(projectRoot, parsed.DESK_BOARD_DIR ?? ".board"),
    tailnetOnly: boolFlag(parsed.DESK_TAILNET_ONLY, true),
    webDistDir: resolve(projectRoot, parsed.DESK_WEB_DIST_DIR ?? "web/dist"),
    xProfileDir: xProfileDirOf(parsed.DESK_X_PROFILE_DIR, projectRoot, exists),
    webhookAllowedHosts: hostList(parsed.DESK_WEBHOOK_ALLOWED_HOSTS),
    publicRead: parsed.DESK_PUBLIC_READ ?? "off",
    basePath: normalizeBasePath(parsed.DESK_BASE_PATH),
    tailscaleLogins: hostList(parsed.DESK_TAILSCALE_LOGINS),
    tailscaleServe,
    exeDevEmails,
    trustProxy: boolFlag(parsed.DESK_TRUST_PROXY, Boolean(exeDevEmails.size)),
    allowedOrigins: originList(parsed.DESK_ALLOWED_ORIGINS),
  };
};

const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "::1"]);
const TAILNET_V6_PREFIX = /^fd7a:115c:a1e0:/i;

/** Tailscale CGNAT range `100.64.0.0/10`: first octet 100, second octet 64-127. */
const isTailnetV4 = (ip: string): boolean => {
  const [first, second] = ip.split(".").map(Number);
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
};

/** Source-IP gate: loopback, `100.64.0.0/10`, or the Tailscale ULA `fd7a:115c:a1e0::/48`. */
export const isTailnetOrLoopbackIp = (rawIp: string): boolean => {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  if (LOOPBACK.has(ip)) return true;
  if (isIPv4(ip)) return isTailnetV4(ip);
  return isIPv6(ip) && TAILNET_V6_PREFIX.test(ip);
};
