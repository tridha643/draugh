import { setTimeout as sleep } from "node:timers/promises";
import { drain, openRoutes } from "./t3-routes.mjs";

async function serve() {
  const origin = process.env.DRAUGH_URL;
  if (new URL(origin).hostname !== "127.0.0.1") throw new Error("Use the local Draugh loopback origin");
  const routes = openRoutes(process.env.DRAUGH_RELAY_DIR);
  console.log(new Date().toISOString(), "Draugh relay ready", origin);
  while (true) {
    const pending = routes.all();
    for (const batch of Map.groupBy(pending, (_, i) => Math.floor(i / 8)).values()) {
      await Promise.all(
        batch.map(async (route) => {
          try {
            await drain(routes, route, origin);
          } catch (error) {
            console.error(new Date().toISOString(), "retry", route.board, error.code ?? error.name);
          }
        }),
      );
    }
    await sleep(5000);
  }
}

await serve();
