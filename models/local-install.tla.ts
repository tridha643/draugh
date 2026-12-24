// why: the user runs these commands one at a time, so each is one step. Every install folder shares the container and its volume. Not checked: a signal just after the CLI link is made, which leaves a dead link that blocks the next install, downloads, checksums, ports, volumes from before the password was kept there and two installs at once.
type Password = 0 | 1 | 2 | 3;

let installing = false;
let folder: "missing" | "partial" | "installed" = "missing";
let passwordFile: Password = 0;
let volume: Password = 0;
let passwordsMade: Password = 0;
let container = false;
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

// why: the signal traps exit, which runs the EXIT trap in every shell.
export const installIsInterrupted = () => {
  if (!installing) return;
  installing = false;
  folder = "missing";
};

// why: an install never overwrites another, so an upgrade starts by removing the folder.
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
