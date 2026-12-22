import { createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { DeskEvent, type WebhookEvent, type WebhookRecord } from "../../domain/api.ts";
import { eventData, matchesEventCard, occurrenceOf, routinePayloadOf } from "../../domain/events.ts";
import { classifyIp, isAllowedResolvedWebhookIp, webhookHostOf } from "../../domain/webhooks.ts";

export const WEBHOOK_TIMEOUT_MS = 5_000;

export type HostLookup = (hostname: string) => Promise<ReadonlyArray<string>>;

export const defaultLookup: HostLookup = async (hostname) => {
  const entries = await dnsLookup(hostname, { all: true });
  return entries.map((entry) => entry.address);
};

export const drainBoundedBody = async (res: Response, maxBytes: number): Promise<void> => {
  const reader = res.body?.getReader();
  if (reader === undefined) return;
  let seen = 0;
  try {
    while (seen < maxBytes) {
      const { done, value } = await reader.read();
      if (done) return;
      seen += value.byteLength;
    }
    await reader.cancel();
  } finally {
    reader.releaseLock();
  }
};

export const verifyWebhookTarget = async (
  rawUrl: string,
  allowedHosts: ReadonlySet<string>,
  lookupIp: HostLookup,
): Promise<boolean> => {
  const host = webhookHostOf(rawUrl);
  if (classifyIp(host) !== "invalid") return true;
  const addresses = await lookupIp(host);
  return addresses.length !== 0 && addresses.every((ip) => isAllowedResolvedWebhookIp(host, ip, allowedHosts));
};

export const signWebhookBody = (secret: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

export const signStandardWebhook = (secret: string, id: string, timestamp: number, body: string): string => {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
};

interface Delivery {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

const deskDelivery = (hook: WebhookRecord, event: DeskEvent, body: string): Delivery => ({
  body,
  headers: {
    "X-Desk-Event": event.type,
    "X-Desk-Delivery": String(event.seq),
    "X-Desk-Signature-256": signWebhookBody(hook.secret, body),
  },
});

const mcpDelivery = (hook: WebhookRecord, event: DeskEvent, name: WebhookEvent, boardId: string, nowMs: number) => {
  const body = JSON.stringify({ ...occurrenceOf(event, name, eventData(event, boardId)), cursor: null });
  const id = `msg_${randomBytes(12).toString("hex")}`;
  const timestamp = Math.floor(nowMs / 1_000);
  return {
    body,
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signStandardWebhook(hook.secret, id, timestamp, body),
      "X-MCP-Subscription-Id": hook.id,
    },
  } satisfies Delivery;
};

export const deliveryFor = (
  hook: WebhookRecord,
  event: DeskEvent,
  name: WebhookEvent,
  boardId: string,
  nowMs: number,
): Delivery => {
  if (hook.format === "mcp-events") return mcpDelivery(hook, event, name, boardId, nowMs);
  const payload = hook.format === "grok-routine" ? routinePayloadOf(event, name, boardId) : event;
  return deskDelivery(hook, event, JSON.stringify(payload));
};

export const authorizationOf = (hook: WebhookRecord): Record<string, string> =>
  hook.bearerToken === null ? {} : { Authorization: `Bearer ${hook.bearerToken}` };

export const isExpired = (hook: WebhookRecord, nowMs: number): boolean =>
  hook.expiresAt !== null && Date.parse(hook.expiresAt) <= nowMs;

export const wantsEvent = (hook: WebhookRecord, name: WebhookEvent, event: DeskEvent): boolean =>
  hook.events.includes(name) && matchesEventCard(event, hook.cardId);
