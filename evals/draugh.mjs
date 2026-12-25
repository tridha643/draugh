import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const freePort = async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  return port;
};

const request = async (origin, method, path, body) => {
  const res = await fetch(origin + path, {
    method,
    headers: { "content-type": "application/json", origin },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
};

const servers = new Set();
process.prependListener("exit", () => servers.forEach((server) => server.kill("SIGKILL")));

/** Serves `repo`'s own code on an empty Board folder. */
async function serve({ repo, databaseUrl, dir }) {
  const [port, sandboxPort] = [await freePort(), await freePort()];
  const boardDir = mkdtempSync(join(dir, "board-"));
  const server = spawn("node", ["src/main.ts", "serve"], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache/ms-playwright"),
      DESK_DATABASE_URL: databaseUrl,
      DESK_BOARD_DIR: boardDir,
      DESK_PORT: String(port),
      DESK_SANDBOX_PORT: String(sandboxPort),
      DESK_WEB_DIST_DIR: join(repo, "web/dist"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  servers.add(server);
  const url = `http://127.0.0.1:${port}`;
  let log = "";
  // why: a taken port already answers, so only this server's own words prove that it is up.
  await new Promise((resolve, reject) => {
    server.stderr.on("data", (chunk) => {
      log += chunk;
      if (log.includes(`listening on ${url}`)) resolve();
    });
    server.once("exit", () => reject(new Error(`Draugh did not start: ${log}`)));
  });
  return { url, server };
}

/** A throwaway Draugh, with what a person can do on it. */
export async function startDraugh({ repo, databaseUrl, browser, dir }) {
  const start = () => serve({ repo, databaseUrl, dir });
  const { url, server } = await start().catch(start);
  const human = (method, path, body, board = "main") =>
    request(url, method, `${path}${path.includes("?") ? "&" : "?"}board=${board}`, body);
  const { token } = await human("POST", "/auth/grants", { instance: "claude@eval", write: true, edit: true });
  const workspace = () => human("GET", "/v1/workspace");
  let keys = 0;

  /** Everything on a Board, with full Card bodies, as the checks read it. */
  const board = async (id = "main") => {
    const state = await human("GET", "/v1/board", undefined, id);
    const cards = await Promise.all(state.cards.map((c) => human("GET", `/v1/cards/${c.id}?raw=true`, undefined, id)));
    return { ...state, id, cards: state.cards.map((c, i) => ({ ...c, ...cards[i] })) };
  };

  const open = async (id, viewport) => {
    const page = await browser.newPage({ viewport });
    await page.goto(`${url}/?board=${id}`);
    return page;
  };

  const shootBoard = async (id, path) => {
    const page = await open(id, { width: 1600, height: 1000 });
    await page.waitForTimeout(2_500);
    await page.keyboard.press("Shift+1");
    await page.waitForTimeout(1_500);
    await page.screenshot({ path });
    await page.close();
  };

  return {
    url,
    token,
    human,
    workspace,
    board,
    /** Keeps a Board open as a person might. The server only guesses a Card's height until a page draws it. */
    watch: (id = "main") => open(id, { width: 1440, height: 900 }),
    card: (id, kind, title, content, { board: on, ...rest } = {}) =>
      human(
        "PUT",
        `/v1/cards/${id}`,
        { kind, title, content, baseVersion: null, idempotencyKey: `seed-${keys++}`, ...rest },
        on,
      ),
    mark: (cardId, text, y = 60) =>
      human("POST", "/v1/marks", { text, target: { cardId, x: 40, y, w: 480, h: 120 }, anchor: { x: 60, y: y + 20 } }),
    send: (markIds) => human("POST", "/v1/feedback/submit", { markIds }),
    /** Opens and pictures each Board in use. Cards take their real height when a page draws them. */
    async shoot(path) {
      const boards = await Promise.all(
        (await workspace()).boards.map(({ id }) => board(id).then((state) => [id, state])),
      );
      const used = boards.filter(([, { cards, ink }]) => cards.length + ink.length > 0);
      await Promise.all(used.map(([id]) => shootBoard(id, `${path}.${id}.png`)));
    },
    async stop() {
      server.kill("SIGKILL");
      await once(server, "exit");
    },
  };
}
