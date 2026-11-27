import { render } from "solid-js/web";
import { App } from "./App";
import { openSettings } from "./lib/settings";
import { settingsBackend } from "./lib/platform";
import { createAppState } from "./state";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/workspace.css";
import "./styles/chat.css";

// Settings load before the first render, so the saved look and panel sizes are
// on screen from the first frame (no flash of defaults, no slide into place).
const store = await openSettings(settingsBackend());
render(() => {
  const app = createAppState(store);
  // Dev builds only: lets scripted checks reach the app state from DevTools.
  if (import.meta.env.DEV) (window as unknown as { __nova: typeof app }).__nova = app;
  return <App app={app} />;
}, document.getElementById("root")!);
