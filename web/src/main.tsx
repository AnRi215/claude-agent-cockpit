import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startCockpit } from "./store";
import { startInputModality } from "./inputModality";
import { applyTheme, loadColorMode, resolveTheme } from "./theme";
import "./styles.css";
import "./pets.css";
import "./help.css";

applyTheme(resolveTheme(loadColorMode()));
startCockpit();
startInputModality();

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
