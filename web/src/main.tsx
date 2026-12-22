import { LoginGate } from "./components/LoginGate";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Desk } from "./Desk";
import { trackSoftKeyboard } from "./softKeyboard";
import { reloadOnStaleBuild } from "./staleBuild";
import "./styles.css";

reloadOnStaleBuild();
trackSoftKeyboard();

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
