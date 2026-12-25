// Dev rig for the embeddable engine: serves the example host page and the built engine bundle, and proxies
// everything else (the /v1 API, SSE, the /v1/ws WebSocket, /a assets, /p permalinks) to a running Draugh server,
// so the host page is same-origin with the API. Not shipped; a local test rig.
//
//   node examples/embed-host/serve.mjs                       # proxies to :4242, serves :5180
//   ORIGIN=http://127.0.0.1:4242 PORT=5180 node examples/embed-host/serve.mjs
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = join(here, "..", "..", "web", "dist-embed");
const ORIGIN = new URL(process.env.ORIGIN ?? "http://127.0.0.1:4242");
const PORT = Number(process.env.PORT ?? 5180);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

const serveFile = async (res, path) => {
  const body = await readFile(path).catch(() => null);
  if (body === null) return false;
  res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
  res.end(body);
  return true;
};

const proxy = (req, res) => {
  const upstream = httpRequest(
    { hostname: ORIGIN.hostname, port: ORIGIN.port, path: req.url, method: req.method, headers: req.headers },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    res.writeHead(502);
    res.end("upstream error");
  });
  req.pipe(upstream);
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url, `http://localhost:${PORT}`).pathname;
  if (path === "/" || path === "/index.html") return void (await serveFile(res, join(here, "index.html")));
  if (path.startsWith("/engine/")) {
    const rel = normalize(path.slice("/engine/".length)).replace(/^(\.\.[/\\])+/, "");
    if (await serveFile(res, join(ENGINE_DIR, rel))) return;
    res.writeHead(404);
    return void res.end("engine asset not found; run pnpm web:build");
  }
  proxy(req, res);
});

// `/v1/ws` upgrades: replay the request line and headers upstream, then splice the two sockets.
server.on("upgrade", (req, socket, head) => {
  const upstream = connect(Number(ORIGIN.port) || 80, ORIGIN.hostname, () => {
    const headers = Object.entries(req.headers).map(([name, value]) => `${name}: ${value}\r\n`).join("");
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n`);
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(PORT, () => console.log(`embed host on http://localhost:${PORT} → proxying to ${ORIGIN.origin}`));
