import { Schema } from "effect";
import { failureMessage } from "../adapters/http/client.ts";
import type { CliIo } from "./cli-context.ts";

export const requestJson = async <S extends Schema.Decoder<unknown>>(
  io: CliIo,
  schema: S,
  url: string,
  body?: unknown,
  token?: string,
): Promise<S["Type"]> => {
  const res = await io.fetchImpl(url, {
    ...(body !== undefined && token !== undefined ? { redirect: "error" } : {}),
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(failureMessage(res.status, payload));
  return Schema.decodeUnknownSync(schema)(payload);
};
