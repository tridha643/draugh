import { LoginGate } from "./components/LoginGate";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Desk } from "./Desk";
import { reloadOnStaleBuild } from "./staleBuild";
import "./styles.css";

reloadOnStaleBuild();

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
