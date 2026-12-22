const RELOADED_AT_KEY = "draugh.stale-build-reload";
const RELOAD_GAP_MS = 60_000;

// why: a deploy replaces the hashed files, so a tab opened before it blanks when it first needs one. Reload once to get the new build.
export function reloadOnStaleBuild(reload: () => void = () => location.reload()): void {
  window.addEventListener("vite:preloadError", () => {
    try {
      if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT_KEY)) < RELOAD_GAP_MS) return;
      sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
    } catch {
      return;
    }
    reload();
  });
}
