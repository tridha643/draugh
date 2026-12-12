import { runStdioMcp } from "../src/adapters/mcp/server.ts";
import { createBridge } from "./t3-bridge.mjs";
import { openRoutes } from "./t3-routes.mjs";

runStdioMcp(
  createBridge({
    thread: process.env.T3CODE_THREAD_ID?.trim(),
    url: process.env.DRAUGH_URL?.replace(/\/+$/, ""),
    token: process.env.DRAUGH_TOKEN?.trim(),
    routes: openRoutes(process.env.DRAUGH_RELAY_DIR),
  }),
);
