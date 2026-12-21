import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { config } from "./lib/config";
import { start } from "./lib/machine";

document.title = config.title;
start();
const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element to draw the demo in.");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
