import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { expect, onTestFinished, test } from "vitest";

const script = readFileSync(new URL("kyber.mjs", import.meta.url), "utf8");
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();

/** Installs that share one container and volume, under a name that never touches the real `draugh-kyber`. */
function machine() {
  const dir = mkdtempSync(join(tmpdir(), "draugh-kyber-"));
  const name = `draugh-test-${process.pid}-${Date.now()}`;
  onTestFinished(() => {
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
      mkdirSync(join(root, "scripts"), { recursive: true });
      mkdirSync(join(root, "data"));
      writeFileSync(join(root, "scripts", "kyber.mjs"), script.replaceAll("draugh-kyber", name));
      return {
        config,
        async start() {
          execFileSync(process.execPath, [join(root, "scripts", "kyber.mjs")], { stdio: "pipe" });
          const url = readFileSync(config, "utf8").trim();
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

test("a new install connects to the database an earlier install created", { timeout: 60_000 }, async () => {
  const { install, removeContainer } = machine();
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

test("an install from before the volume kept its password stays as it was", { timeout: 60_000 }, async () => {
  const { install, createEarlierContainer, removeContainer, forgetPassword } = machine();
  const earlier = install("earlier");
  const url = createEarlierContainer("earlier-password");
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
