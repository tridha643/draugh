/**
 * Models installing Draugh, interrupting it, replacing the install folder and starting Postgres: `install_draugh` in
 * `scripts/install.sh`, and `credentials` and `launch` in `scripts/kyber.mjs`. The password file lives in the install
 * folder. The container and its volume are shared by every folder on the machine, and Postgres only reads
 * `POSTGRES_PASSWORD` when its volume is empty. The user runs these commands one at a time, so each is one step.
 *
 * Left out: downloads, checksums, ports (a reused container keeps its old port, which fails the same way), and two
 * installs at once, where `mkdir` lets only one through.
 */
type Password = 0 | 1 | 2 | 3;

/** `dash`, which is `/bin/sh` on Debian and Ubuntu, skips an EXIT trap when a signal kills it. `bash` runs it. */
let shell: "bash" | "dash";
let folder: "missing" | "partial" | "installed" = "missing";
let passwordFile: Password = 0;
let volume: Password = 0;
let passwordsMade: Password = 0;
let container = false;
/** `kyber.mjs` printed that Postgres is ready, for the current password file. */
let saidReady = false;

export const install = () => {
  if (folder !== "missing") return;
  folder = "installed";
};

export const installIsInterrupted = () => {
  if (folder !== "missing") return;
  if (shell === "dash") folder = "partial";
};

/** Existing installations are never overwritten, so an upgrade starts by removing the folder. */
export const removeInstall = () => {
  if (folder !== "installed") return;
  folder = "missing";
  passwordFile = 0;
  saidReady = false;
};

export const removeContainer = () => {
  container = false;
  saidReady = false;
};

export const startKyber = () => {
  if (folder !== "installed") return;
  if (passwordFile === 0) {
    if (passwordsMade === 3) return;
    passwordsMade = passwordsMade === 0 ? 1 : passwordsMade === 1 ? 2 : 3;
    passwordFile = passwordsMade;
  }
  if (volume === 0) volume = passwordFile;
  container = true;
  saidReady = true;
};

export const readyMeansDraughCanConnect = () => !saidReady || (container && passwordFile === volume);

export const interruptedInstallCanRunAgain = () => folder !== "partial";
