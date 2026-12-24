import { logToServer, startBrowserLog } from "./browserLog";
import { LoginGate } from "./components/LoginGate";
import { trackInstantUi } from "./engine/device";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Desk } from "./Desk";
import { trackSoftKeyboard } from "./softKeyboard";
import { reloadOnStaleBuild } from "./staleBuild";
import "./styles.css";

startBrowserLog();
reloadOnStaleBuild(() => {
  logToServer("stale-build");
  location.reload();
});
trackSoftKeyboard();
trackInstantUi();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <LoginGate>
        <Desk />
      </LoginGate>
    </StrictMode>,
  );
}
