import { isDeskError, toApiErrorEnvelope } from "../ports/errors.ts";

export const describeError = (err: unknown): string => {
  if (isDeskError(err)) return JSON.stringify(toApiErrorEnvelope(err));
  return err instanceof Error ? err.message : String(err);
};
