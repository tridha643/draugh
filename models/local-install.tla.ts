/**
 * Models installing Draugh, interrupting it, replacing the install folder and starting Postgres: `install_draugh` in
 * `scripts/install.sh`, and `startKyber` in `scripts/kyber.mjs`. `data/kyber.url` lives in the install folder. The
 * container and its volume are shared by every folder on the machine, and the volume keeps the password it was set up
 * with. The user runs these commands one at a time, so each is one step.
 *
 * Left out: downloads, checksums, ports (read back from the container on every start), volumes from before the password
 * was kept there, and two installs at once, where `mkdir` lets only one through.
 */
type Password = 0 | 1 | 2 | 3;

let installing = false;
let folder: "missing" | "partial" | "installed" = "missing";
let passwordFile: Password = 0;
let volume: Password = 0;
let passwordsMade: Password = 0;
let container = false;
/** `kyber.mjs` printed that Postgres is ready, for the current password file. */
let saidReady = false;

export const startInstall = () => {
  if (folder !== "missing") return;
  installing = true;
  folder = "partial";
};

export const finishInstall = () => {
  if (!installing) return;
  installing = false;
  folder = "installed";
};

/** The signal traps exit, which runs the EXIT trap in every shell. */
export const installIsInterrupted = () => {
  if (!installing) return;
  installing = false;
  folder = "missing";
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
  else passwordFile = volume;
  container = true;
  saidReady = true;
};

export const readyMeansDraughCanConnect = () => !saidReady || (container && passwordFile === volume);

export const interruptedInstallCanRunAgain = () => installing || folder !== "partial";
