import { API_ROUTES, type ApiRoute } from "../../domain/api.ts";
import type { AuthedCtx, RequestCtx } from "./request-context.ts";
import type { AuthedRoute, AuthedRouteHandlers, OpenRoute, OpenRouteHandlers } from "./route-handlers.ts";
import { assetRoutes } from "./routes/assets.ts";
import { authRoutes } from "./routes/auth.ts";
import { boardRoutes } from "./routes/board.ts";
import { canvasRoutes } from "./routes/canvas.ts";
import { sendCardPdf } from "./routes/card-pdf.ts";
import { cardRoutes } from "./routes/cards.ts";
import { eventRoutes } from "./routes/events.ts";
import { feedbackRoutes } from "./routes/feedback.ts";
import { markRoutes } from "./routes/marks.ts";
import { mcpRoutes, openMcpRoutes } from "./routes/mcp.ts";
import { openServiceInfoRoutes, serviceInfoRoutes } from "./routes/service-info.ts";
import { traceRoutes } from "./routes/trace.ts";
import { workspaceRoutes } from "./routes/workspace.ts";

type Route =
  | (Pick<OpenRoute, "method" | "template" | "auth"> & {
      readonly path: RegExp;
      readonly run: (ctx: RequestCtx) => Promise<void>;
    })
  | (Pick<AuthedRoute, "method" | "template" | "auth"> & {
      readonly path: RegExp;
      readonly run: (ctx: AuthedCtx) => Promise<void>;
    });

const pathPattern = (template: string): RegExp =>
  new RegExp(`^${template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);

const OPEN_HANDLERS = {
  ...openServiceInfoRoutes,
  ...openMcpRoutes,
} satisfies Required<OpenRouteHandlers>;

const AUTHED_HANDLERS = {
  ...serviceInfoRoutes,
  ...mcpRoutes,
  ...authRoutes,
  ...workspaceRoutes,
  ...boardRoutes,
  ...canvasRoutes,
  ...cardRoutes,
  "POST /v1/cards/pdf": sendCardPdf,
  ...markRoutes,
  ...feedbackRoutes,
  ...traceRoutes,
  ...eventRoutes,
  ...assetRoutes,
} satisfies Required<AuthedRouteHandlers>;

const bindRoute = (spec: ApiRoute): Route =>
  spec.auth === "tailnet"
    ? { ...spec, path: pathPattern(spec.template), run: OPEN_HANDLERS[spec.key] }
    : { ...spec, path: pathPattern(spec.template), run: AUTHED_HANDLERS[spec.key] };

const ROUTES: ReadonlyArray<Route> = API_ROUTES.map(bindRoute);

export const EMPTY_ROUTE_PARAMS: Readonly<Record<string, string>> = {};

const STATIC_ROUTES = new Map<string, Map<string, Route>>();

const DYNAMIC_ROUTES = new Map<string, Array<Route>>();

for (const route of ROUTES) {
  if (!route.template.includes(":")) {
    let byPath = STATIC_ROUTES.get(route.method);
    if (byPath === undefined) {
      byPath = new Map();
      STATIC_ROUTES.set(route.method, byPath);
    }
    byPath.set(route.template, route);
  } else {
    let list = DYNAMIC_ROUTES.get(route.method);
    if (list === undefined) {
      list = [];
      DYNAMIC_ROUTES.set(route.method, list);
    }
    list.push(route);
  }
}

export const matchRoute = (method: string, pathname: string) => {
  const exact = STATIC_ROUTES.get(method)?.get(pathname);
  if (exact !== undefined) return { route: exact, params: EMPTY_ROUTE_PARAMS };
  const dynamic = DYNAMIC_ROUTES.get(method);
  if (dynamic === undefined) return null;
  for (const route of dynamic) {
    const match = route.path.exec(pathname);
    if (match !== null) return { route, params: match.groups ?? EMPTY_ROUTE_PARAMS };
  }
  return null;
};
