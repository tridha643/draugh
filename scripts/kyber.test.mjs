import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import setup, { installKyber, startKyber } from "./kyber.mjs";

vi.mock("node:child_process", { spy: true });

const script = readFileSync(new URL("kyber.mjs", import.meta.url), "utf8");
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();

test("setup removes only abandoned test databases before starting another", async () => {
  vi.stubEnv("DRAUGH_TEST_DATABASE_URL", undefined);
  const probe = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    expect(signal).toBe(0);
    if (pid === 101) return true;
    throw Object.assign(new Error(), { code: pid === 102 ? "EPERM" : "ESRCH" });
  });
  onTestFinished(() => {
    vi.unstubAllEnvs();
    probe.mockRestore();
    execFileSync.mockReset();
  });
  const removed = [];
  execFileSync.mockImplementation((command, args) => {
    expect(command).toBe("docker");
    if (args[0] === "run") {
      const flags = ["-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"];
      expect(args.slice(-7)).toEqual(["postgres", ...flags]);
      throw new Error("starting next database");
    }
    if (args[0] === "ps") {
      expect(args).toEqual(["ps", "-a", "--filter", "label=draugh.test.pid", "--format", '{{.Names}} {{.Label "draugh.test.pid"}}']);
      return "running 101\nprotected 102\ndraugh-kyber 103\norphan 103";
    }
    if (args[1] === "ls") {
      expect(args).toEqual(["volume", "ls", "-q", "--filter", "name=^draugh-test-"]);
      return "draugh-test-101-1\ndraugh-test-103-2\nother-draugh-test-103-2\ndraugh-test-103-2-backup";
    }
    removed.push(args);
    return "";
  });
  await expect(setup()).rejects.toThrow("starting next database");
  expect(removed).toEqual([
    ["rm", "-fv", "orphan"],
    ["rm", "-fv", "draugh-test-103-2"],
    ["volume", "rm", "-f", "draugh-test-103-2"],
  ]);
});

test.each([
  ["a filter that matches no database test", ["src/domain/board.test.ts"], false, false],
  ["a filter that matches a database test", ["src/domain/board.test.ts", "src/adapters/kyber/store.test.ts"], false, true],
  ["no filter", undefined, false, true],
  ["watch mode", ["src/domain/board.test.ts"], true, true],
])("setup with %s", async (_, filenamePattern, watch, starts) => {
  vi.stubEnv("DRAUGH_TEST_DATABASE_URL", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    execFileSync.mockReset();
  });
  execFileSync.mockImplementation(() => {
    throw new Error("starting database");
  });
  const globTestSpecifications = async (filters) => filters.map((moduleId) => ({ moduleId }));
  const run = setup({ vitest: { filenamePattern, config: { watch }, globTestSpecifications } });
  await (starts ? expect(run).rejects.toThrow("starting database") : expect(run).resolves.toBeUndefined());
});

let nextMachine = 0;

/** Installs that share one container and volume, under a name that never touches the real `draugh-kyber`. */
function machine(registerCleanup) {
  const dir = mkdtempSync(join(tmpdir(), "draugh-kyber-"));
  const name = `draugh-test-${process.pid}-${Date.now() * 100 + ++nextMachine}`;
  registerCleanup(() => {
    docker("rm", "-f", name);
    docker("volume", "rm", "-f", name);
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    removeContainer: () => docker("rm", "-f", name),
    forgetPassword: () => docker("exec", name, "rm", "-f", "/var/lib/postgresql/draugh.password"),
    createEarlierContainer(password) {
      const image = /const image = "(.+)"/.exec(script)[1];
      const options = ["--name", name, "-p", "127.0.0.1::5432", "-v", `${name}:/var/lib/postgresql`];
      docker("run", "-d", ...options, "-e", `POSTGRES_PASSWORD=${password}`, image);
      return `postgres://postgres:${password}@${docker("port", name, "5432/tcp")}/postgres`;
    },
    install(folder) {
      const root = join(dir, folder);
      const config = join(root, "data", "kyber.url");

      return {
        config,
        async start() {
          const url = await installKyber(pathToFileURL(join(root, "data") + "/"), name);
          expect(readFileSync(config, "utf8")).toBe(url + "\n");
          const sql = postgres(url, { connect_timeout: 5 });
          try {
            await sql`select 1`;
          } finally {
            await sql.end();
          }
          return url;
        },
        remove: () => rmSync(root, { recursive: true, force: true }),
      };
    },
  };
}

describe.concurrent("kyber containers", () => {
  test("a new install connects to the database an earlier install created", { timeout: 60_000 }, async ({ onTestFinished: cleanup }) => {
    const { install, removeContainer } = machine(cleanup);
    const first = install("first");
    const url = await first.start();

    const second = install("second");
    expect(await second.start()).toBe(url);

    first.remove();
    second.remove();
    removeContainer();
    const replacement = await install("replacement").start();
    expect(new URL(replacement).password).toBe(new URL(url).password);
  });

  test("an install from before the volume kept its password stays as it was", { timeout: 60_000 }, async ({ onTestFinished: cleanup }) => {
    const { install, createEarlierContainer, removeContainer, forgetPassword } = machine(cleanup);
    const earlier = install("earlier");
    const url = createEarlierContainer("earlier-password");
    mkdirSync(join(earlier.config, ".."), { recursive: true });
    writeFileSync(earlier.config, url + "\n");
    expect(await earlier.start()).toBe(url);
    removeContainer();
    expect(await earlier.start()).toBe(url);

    // Its folder and container are gone, so nothing but the volume's data is left.
    earlier.remove();
    forgetPassword();
    removeContainer();
    await install("replacement").start();
  });

  test("temporary databases use the container credentials without persisting them", { timeout: 60_000 }, async ({ onTestFinished: cleanup }) => {
    const db = await startKyber(true);
    cleanup(db.stop);
    const ports = docker("ps", "--filter", `label=draugh.test.pid=${process.pid}`, "--format", "{{.Ports}}");
    expect(ports).toContain(`127.0.0.1:${new URL(db.url).port}->5432/tcp`);
    const sql = postgres(db.url, { connect_timeout: 5 });
    try {
      const [row] = await sql`select pg_stat_file('/var/lib/postgresql/draugh.password', true) is null as temporary`;
      expect(row.temporary).toBe(true);
      expect(await sql`show fsync`).toEqual([{ fsync: "on" }]);
    } finally {
      await sql.end();
    }
  });
});
