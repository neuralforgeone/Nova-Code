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
import "./styles/sessions.css";
import "./styles/ship.css";
import "./styles/review.css";
import "./styles/map.css";
import "./styles/maproute.css";
import "./styles/sky.css";
import "./styles/browser.css";
import "./styles/power.css";
import "./styles/controls.css";
import { guardComposing } from "./lib/ime";
import { installTextMenu } from "./lib/textmenu";
import { TextMenu } from "./components/TextMenu";

// Settings load before the first render, so the saved look and panel sizes are
// on screen from the first frame (no flash of defaults, no slide into place).
const store = await openSettings(settingsBackend());
// Language and motion apply before the first render: the boot animation reads
// the motion setting when it mounts, and nothing should flash in English.
{
  const { setLang } = await import("./lib/i18n");
  const { applyMotion } = await import("./lib/motion");
  setLang(store.current.prefs.language);
  applyMotion(store.current.prefs.motion);
  document.documentElement.dataset.density = store.current.prefs.density;
}
// First of all key handlers, so it can keep a key from the others.
guardComposing();
// No browser behavior in the app windows: the app's own text menu on right-click, and
// DevTools on F12 / ctrl shift i in dev builds only (WebView2's own keys are off).
installTextMenu();
if (import.meta.env.DEV)
  window.addEventListener("keydown", (e) => {
    if (e.key === "F12" || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "i")) void import("@tauri-apps/api/core").then(({ invoke }) => invoke("devtools_open").catch(() => {}));
  });

if (location.hash === "#mini") {
  // The always-on-top mini chat window: its own small app, fed by the main window.
  const { MiniApp } = await import("./components/MiniApp");
  const { applyTheme, resolveLook } = await import("./lib/theme");
  const light = matchMedia("(prefers-color-scheme: light)").matches;
  applyTheme(document.documentElement, resolveLook(store.current.look, light), store.current.accent);
  document.body.classList.add("mini-body");
  render(() => (
    <>
      <MiniApp />
      <TextMenu />
    </>
  ), document.getElementById("root")!);
} else render(() => {
  const app = createAppState(store);
  // Dev builds only: lets scripted checks reach the app state from DevTools.
  if (import.meta.env.DEV) (window as unknown as { __nova: typeof app }).__nova = app;
  if (import.meta.env.DEV) (window as unknown as { __novaTestImage: () => Promise<void> }).__novaTestImage = () => import("./lib/images").then((m) => m.devTestImage(app));
  return (
    <>
      <App app={app} />
      <TextMenu />
    </>
  );
}, document.getElementById("root")!);
