import { Schema } from "effect";
import type { ApiRoute } from "../../domain/api.ts";
import { readJsonBody } from "./request-body.ts";
import type { AuthedCtx, RequestCtx } from "./request-context.ts";
import { type ResponseHeaders, sendJson } from "./responses.ts";

export type OpenRoute = Extract<ApiRoute, { readonly auth: "tailnet" }>;

export type AuthedRoute = Exclude<ApiRoute, OpenRoute>;

export type OpenRouteHandlers = Partial<Record<OpenRoute["key"], (ctx: RequestCtx) => Promise<void>>>;

export type AuthedRouteHandlers = Partial<Record<AuthedRoute["key"], (ctx: AuthedCtx) => Promise<void>>>;

/** The common handler shape: decode the JSON body, call the API with it, answer with the result as JSON. */
export const jsonBodyRoute =
  <Ctx extends RequestCtx, A, B>(
    status: number,
    schema: Schema.Decoder<A>,
    call: (req: A, ctx: Ctx) => Promise<B>,
    headers?: ResponseHeaders,
  ) =>
  async (ctx: Ctx): Promise<void> =>
    sendJson(ctx.res, status, await call(await readJsonBody(ctx, schema), ctx), headers);
