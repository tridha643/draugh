import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const image = "ghcr.io/reylosql/kyber:18@sha256:a771b0020b21067a1d95fc559fe723d8d30274ca7458ed25ad5f00b404139bd3";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const data = new URL("../data/", import.meta.url);
const configFor = (directory) => new URL("kyber.url", directory);
const name = "draugh-kyber";
// Postgres reads POSTGRES_PASSWORD only while its volume is empty, so the volume keeps the password for later installs.
const volumePassword = String.raw`set -eu
file=/var/lib/postgresql/draugh.password
if [ ! -s "$file" ]; then
  printf '%s\n' '\getenv password POSTGRES_PASSWORD' "ALTER ROLE postgres PASSWORD :'password';" |
    psql -q -U postgres -v ON_ERROR_STOP=1
  (umask 077; printf %s "$POSTGRES_PASSWORD" > "$file")
fi
cat "$file"`;

// Test data is thrown away, so tests don't wait for the disk. CI passes the same settings.
const FAST = ["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"];

async function ready(id) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      docker("exec", id, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres");
    } catch {
      await delay(250);
      continue;
    }
    return new URL(`tcp://${docker("port", id, "5432/tcp")}`).port;
  }
  throw new Error("Postgres did not become ready");
}

async function credentials(temporary, config) {
  if (temporary) return { password: randomBytes(24).toString("hex") };
  if (existsSync(config)) return new URL(readFileSync(config, "utf8"));
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  return { password: randomBytes(24).toString("hex"), port };
}

async function launch(temporary, name, config) {
  const { password, port } = await credentials(temporary, config);
  const reuse = !temporary && docker("ps", "-aq", "--filter", `name=^/${name}$`);
  const options = temporary
    ? ["--label", `draugh.test.pid=${process.pid}`, "-p", "127.0.0.1::5432"]
    : [
        "--name",
        name,
        "--restart",
        "unless-stopped",
        "-p",
        `127.0.0.1:${port}:5432`,
        "-v",
        `${name}:/var/lib/postgresql`,
      ];
  const command = temporary === "fast" ? FAST : [];
  const id = reuse
    ? docker("start", name)
    : execFileSync("docker", ["run", "-d", ...options, "-e", "POSTGRES_PASSWORD", image, ...command], {
        encoding: "utf8",
        env: { ...process.env, POSTGRES_PASSWORD: password },
      }).trim();
  return { id, password };
}

export async function startKyber(temporary, container = name, config = configFor(data)) {
  const { id, password } = await launch(temporary, container, config);
  const stop = () => docker("rm", "-fv", id);
  try {
    const port = await ready(id);
    const current = temporary ? password : docker("exec", id, "sh", "-c", volumePassword);
    return { url: `postgres://postgres:${current}@127.0.0.1:${port}/postgres`, stop };
  } catch (error) {
    if (temporary) stop();
    throw error;
  }
}

function ownerExited(pid) {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

// A killed Vitest process skips teardown. Other worktrees may still be running.
function cleanTestDatabases() {
  const containers = docker(
    "ps", "-a", "--filter", "label=draugh.test.pid", "--format", '{{.Names}} {{.Label "draugh.test.pid"}}',
  );
  for (const row of containers.split("\n")) {
    const [container, pid] = row.split(" ");
    if (pid && container !== name && ownerExited(pid)) docker("rm", "-fv", container);
  }
  // Install tests keep their named volume between container restarts.
  for (const volume of docker("volume", "ls", "-q", "--filter", "name=^draugh-test-").split("\n")) {
    const match = /^draugh-test-(\d+)-\d+$/.exec(volume);
    if (!match || !ownerExited(match[1])) continue;
    docker("rm", "-fv", volume);
    docker("volume", "rm", "-f", volume);
  }
}

// why: mutation and watch runs reuse one setup for later files, so only a one-off run with a file filter can skip Postgres.
async function needsDatabase(vitest) {
  if (!vitest?.filenamePattern || vitest.config.watch) return true;
  const specifications = await vitest.globTestSpecifications(vitest.filenamePattern);
  return specifications.some(({ moduleId }) => /board-store|DRAUGH_TEST_DATABASE_URL/.test(readFileSync(moduleId)));
}

export default async function setup(project) {
  if (process.env.DRAUGH_TEST_DATABASE_URL || !(await needsDatabase(project?.vitest))) return;
  cleanTestDatabases();
  const db = await startKyber("fast");
  process.env.DRAUGH_TEST_DATABASE_URL = db.url;
  return () => {
    db.stop();
    delete process.env.DRAUGH_TEST_DATABASE_URL;
  };
}

export async function installKyber(directory, container) {
  const config = configFor(directory);
  const db = await startKyber(false, container, config);
  mkdirSync(directory, { recursive: true });
  writeFileSync(config, db.url + "\n", { mode: 0o600 });
  return db.url;
}

if (import.meta.main) {
  const url = await installKyber(data, name);
  console.log(`Draugh Postgres with Kyber is ready on loopback port ${new URL(url).port}`);
}
