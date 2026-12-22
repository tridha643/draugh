import { once } from "node:events";
import { stat } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { dirname } from "node:path";

const serveSockets = new WeakSet<Socket>();
export const viaServe = (socket: Socket): boolean => serveSockets.has(socket);

export const listenPrivate = async (listener: NetServer, path: string) => {
  const dir = await stat(dirname(path));
  if (dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0)
    throw new Error("A proxy socket requires a private directory owned by the server user");
  listener.listen(path);
  await once(listener, "listening");
  return listener;
};

/** Preserve the ingress on keepalive and upgrade, independently of all client headers. */
export const listenForServe = async (http: Server, path: string | undefined) => {
  if (!path) return undefined;
  const listener = createServer((socket) => {
    serveSockets.add(socket);
    http.emit("connection", socket);
  });
  return listenPrivate(listener, path);
};
