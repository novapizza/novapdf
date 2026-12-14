import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { APP_NAME } from "./lib/brand";
import { initThemePicks } from "./hooks/use-theme-picks";
import "./index.css";

// public/theme-boot.js has set light or dark and the custom theme's CSS
// before this runs; this refreshes the cached CSS and tells the window.
initThemePicks();
document.title = APP_NAME;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
