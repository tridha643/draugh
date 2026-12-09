import { isIPv4, isIPv6 } from "node:net";

/** Classification of an IP literal for SSRF and webhook egress gating. */
export type IpClass = "loopback" | "tailnet" | "private" | "public" | "invalid";

/** Default Draugh API (`4242`) and sandbox (`4243`) ports; loopback webhooks may never target them. */
export const DEFAULT_SELF_PORTS: ReadonlySet<number> = new Set([4242, 4243]);

const normalizeHost = (raw: string): string => {
  const lowered = raw.trim().toLowerCase();
  return lowered.startsWith("[") && lowered.endsWith("]") ? lowered.slice(1, -1) : lowered;
};

/** Extracts the normalized hostname (brackets stripped, lowercased) from a valid URL string. */
export const webhookHostOf = (rawUrl: string): string => normalizeHost(new URL(rawUrl).hostname);

const isRfc1918V4 = (a: number, b: number): boolean =>
  a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);

const isSpecialV4 = (a: number, b: number): boolean => a === 0 || (a === 169 && b === 254) || a >= 224;

const classifyIpv4 = (ip: string): Exclude<IpClass, "invalid"> => {
  const parts = ip.split(".");
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  if (a === 127) return "loopback";
  if (a === 100 && b >= 64 && b <= 127) return "tailnet";
  return isRfc1918V4(a, b) || isSpecialV4(a, b) ? "private" : "public";
};

const expandEmbeddedIpv4 = (ip: string): string => {
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (!isIPv4(tail)) return ip;
  const parts = tail.split(".");
  const hi = ((Number(parts[0]) << 8) | Number(parts[1])).toString(16);
  const lo = ((Number(parts[2]) << 8) | Number(parts[3])).toString(16);
  return `${ip.slice(0, lastColon)}:${hi}:${lo}`;
};

const parseHexGroups = (part: string): ReadonlyArray<number> =>
  part === "" ? [] : part.split(":").map((group) => Number.parseInt(group, 16));

const parseIpv6Groups = (raw: string): ReadonlyArray<number> => {
  const normalized = expandEmbeddedIpv4(raw);
  const gap = normalized.indexOf("::");
  if (gap === -1) return parseHexGroups(normalized);
  const left = parseHexGroups(normalized.slice(0, gap));
  const right = parseHexGroups(normalized.slice(gap + 2));
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => 0);
  return [...left, ...zeros, ...right];
};

const isAllZero = (groups: ReadonlyArray<number>, end: number): boolean =>
  groups.slice(0, end).every((group) => group === 0);

const mappedIpv4Of = (groups: ReadonlyArray<number>): string | null => {
  if (!isAllZero(groups, 5) || groups[5] !== 0xffff) return null;
  const hi = Number(groups[6]);
  const lo = Number(groups[7]);
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
};

const isNonPublicV6 = (groups: ReadonlyArray<number>): boolean => {
  const g0 = Number(groups[0]);
  return isAllZero(groups, 6) || (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00;
};

const classifyIpv6 = (ip: string): Exclude<IpClass, "invalid"> => {
  const groups = parseIpv6Groups(ip);
  const mapped = mappedIpv4Of(groups);
  if (mapped !== null) return classifyIpv4(mapped);
  if (isAllZero(groups, 7) && Number(groups[7]) === 1) return "loopback";
  if (Number(groups[0]) === 0xfd7a && Number(groups[1]) === 0x115c && Number(groups[2]) === 0xa1e0) return "tailnet";
  return isNonPublicV6(groups) ? "private" : "public";
};

/** Classifies an IPv4 or IPv6 literal (including IPv4-mapped IPv6), or `"invalid"` for DNS names and junk. */
export const classifyIp = (raw: string): IpClass => {
  const ip = normalizeHost(raw);
  if (isIPv4(ip)) return classifyIpv4(ip);
  if (isIPv6(ip)) return classifyIpv6(ip);
  return "invalid";
};

const effectivePort = (url: URL): number =>
  url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);

const isLoopbackHost = (host: string, ipClass: IpClass): boolean =>
  host === "localhost" || host.endsWith(".localhost") || ipClass === "loopback";

const isTailnetHost = (host: string, ipClass: IpClass): boolean => host.endsWith(".ts.net") || ipClass === "tailnet";

/**
 * Tailnet destinations (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`, `*.ts.net`) over http(s), plus HTTPS DNS names in
 * `allowedHosts`. Loopback targets are rejected by default to prevent Self-SSRF against Draugh's loopback WhoIs;
 * they pass only when explicitly named in `allowedHosts` and never on Draugh's own `blockedPorts`.
 */
export const isAllowedWebhookUrl = (
  raw: string,
  allowedHosts: ReadonlySet<string> = new Set(),
  blockedPorts: ReadonlySet<number> = DEFAULT_SELF_PORTS,
): boolean => {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return false;
  const host = normalizeHost(url.hostname);
  const ipClass = classifyIp(host);
  if (isLoopbackHost(host, ipClass)) {
    return !blockedPorts.has(effectivePort(url)) && allowedHosts.has(host);
  }
  if (isTailnetHost(host, ipClass)) return true;
  return url.protocol === "https:" && ipClass === "invalid" && allowedHosts.has(host);
};

/**
 * Verifies one DNS-resolved IP address for a webhook hostname before connecting:
 * - allowlisted `localhost` / `*.localhost` must resolve to loopback;
 * - `*.ts.net` must resolve to Tailscale tailnet addresses;
 * - external allowlisted HTTPS hosts must resolve strictly to public IPs (blocking DNS rebinding to loopback/private/metadata).
 */
export const isAllowedResolvedWebhookIp = (
  rawHost: string,
  resolvedIp: string,
  allowedHosts: ReadonlySet<string> = new Set(),
): boolean => {
  const host = normalizeHost(rawHost);
  const ipClass = classifyIp(resolvedIp);
  if (host === "localhost" || host.endsWith(".localhost")) {
    return ipClass === "loopback" && allowedHosts.has(host);
  }
  if (host.endsWith(".ts.net")) return ipClass === "tailnet";
  return ipClass === "public";
};
