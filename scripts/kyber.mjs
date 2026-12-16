import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const image = "ghcr.io/reylosql/kyber:18@sha256:8f9aedb7e35574429e8fb4cb9bda98a7222ad682ca9b2f15c93bdf12dbd4dba5";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const data = new URL("../data/", import.meta.url);
const config = new URL("kyber.url", data);
const name = "draugh-kyber";

async function ready(id, password, stop) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      docker("exec", id, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres");
      const port = docker("port", id, "5432/tcp").split(":").at(-1);
      return { url: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`, stop };
    } catch {
      await delay(250);
    }
  }
  throw new Error("Postgres did not become ready");
}

async function credentials(temporary) {
  if (temporary) return { password: randomBytes(24).toString("hex") };
  if (existsSync(config)) return new URL(readFileSync(config, "utf8"));
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  const url = new URL(`postgres://postgres:${randomBytes(24).toString("hex")}@127.0.0.1:${port}/postgres`);
  mkdirSync(data, { recursive: true });
  writeFileSync(config, url.href + "\n", { mode: 0o600, flag: "wx" });
  return url;
}

async function launch(temporary) {
  const { password, port } = await credentials(temporary);
  const reuse = !temporary && docker("ps", "-aq", "--filter", `name=^/${name}$`);
  const options = temporary
    ? ["-p", "127.0.0.1::5432"]
    : [
        "--name",
        name,
        "--restart",
        "unless-stopped",
        "-p",
        `127.0.0.1:${port}:5432`,
        "-v",
        "draugh-kyber:/var/lib/postgresql",
      ];
  const id = reuse
    ? docker("start", name)
    : execFileSync("docker", ["run", "-d", ...options, "-e", "POSTGRES_PASSWORD", image], {
        encoding: "utf8",
        env: { ...process.env, POSTGRES_PASSWORD: password },
      }).trim();
  return { id, password };
}

export async function startKyber(temporary) {
  const { id, password } = await launch(temporary);
  const stop = () => docker("rm", "-fv", id);
  try {
    return await ready(id, password, stop);
  } catch (error) {
    if (temporary) stop();
    throw error;
  }
}

export default async function setup() {
  if (process.env.DRAUGH_TEST_DATABASE_URL) return;
  const db = await startKyber(true);
  process.env.DRAUGH_TEST_DATABASE_URL = db.url;
  return () => {
    db.stop();
    delete process.env.DRAUGH_TEST_DATABASE_URL;
  };
}

if (import.meta.main) {
  const db = await startKyber(false);
  console.log(`Draugh Postgres with Kyber is ready on loopback port ${new URL(db.url).port}`);
}
