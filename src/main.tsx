import { render } from "solid-js/web";
import { App } from "./App";
import { openSettings } from "./lib/settings";
import { settingsBackend } from "./lib/platform";
import { createAppState } from "./state";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";

// Settings load before the first render, so the saved look and panel sizes are
// on screen from the first frame (no flash of defaults, no slide into place).
const store = await openSettings(settingsBackend());
render(() => <App app={createAppState(store)} />, document.getElementById("root")!);
