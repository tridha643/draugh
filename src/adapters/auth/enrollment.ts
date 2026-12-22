import { randomBytes, randomInt } from "node:crypto";
import { Schema } from "effect";
import { EnrollRequest, IssueGrantRequest } from "../../domain/api.ts";
import type { EnrollmentTicket } from "../../ports/auth.ts";

export const MAX_PENDING_ENROLLMENTS = 64;

export const isEnrollment = Schema.is(EnrollRequest);
export const isGrantRequest = Schema.is(IssueGrantRequest);

const MCP_PREFIX = "mcp_";
export const isMcpToken = (token: string) => token.startsWith(MCP_PREFIX);
const OAUTH_PREFIX = "oauth:";
export const isOAuthDelivery = (enrollmentId: string) => enrollmentId.startsWith(OAUTH_PREFIX);
export const oauthDelivery = (key: string) => OAUTH_PREFIX + key;
export const agentToken = (enrollmentId = "") =>
  (isOAuthDelivery(enrollmentId) ? MCP_PREFIX : "") + "drg_" + randomBytes(32).toString("hex");

const LETTERS_WITHOUT_I_OR_O = "ABCDEFGHJKLMNPQRSTUVWXYZ";
export const createTicket = (base: string, now: number): EnrollmentTicket => {
  const letters = Array.from(
    { length: 4 },
    () => LETTERS_WITHOUT_I_OR_O[randomInt(LETTERS_WITHOUT_I_OR_O.length)],
  ).join("");
  const userCode = `${letters}-${String(randomInt(10_000)).padStart(4, "0")}`;
  return {
    enrollmentId: randomBytes(16).toString("hex"),
    userCode,
    approveUrl: `${base}/login?code=${userCode}`,
    expiresAt: new Date(now + 10 * 60 * 1000).toISOString(),
  };
};
