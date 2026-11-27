// App state: settings (persisted), plus window-derived measurements and UI flags
// (not persisted). Components read signals from here and call the actions.

import { createMemo, createSignal } from "solid-js";
import { CommandRegistry } from "./lib/commands";
import { DEFAULT_BINDINGS, KeybindingRegistry } from "./lib/keybindings";
import {
  effectiveBottom,
  effectiveColumns,
  resetPanel as resetPanelSize,
  resetSizes,
  resizeBottom,
  resizeColumn,
  setOpen,
  toggle,
  type LayoutState,
  type Panel,
} from "./lib/layout";
import type { BottomTab, Settings, SettingsStore, SaveState, SidebarView } from "./lib/settings";
import { ACCENTS, LOOKS, resolveLook, type Accent, type Look } from "./lib/theme";
import { toast } from "./lib/toast";

export type AppState = ReturnType<typeof createAppState>;

export function createAppState(store: SettingsStore) {
  const [settings, setSettings] = createSignal<Settings>(store.current);
  const [saveState, setSaveState] = createSignal<SaveState>("saved");
  store.onState(setSaveState);

  // Window-derived, never persisted.
  const [osLight, setOsLight] = createSignal(false);
  const [avail, setAvail] = createSignal(0);
  const [benchH, setBenchH] = createSignal(0);
  const [maximized, setMaximized] = createSignal(false);

  // Overlays.
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);

  const look = createMemo(() => resolveLook(settings().look, osLight()));
  const layout = () => settings().layout;
  const columns = createMemo(() => effectiveColumns(layout(), avail() || 10_000));
  const bottom = createMemo(() => effectiveBottom(layout(), benchH() || 10_000));

  /** Updates settings; `persist: false` while a drag is in progress. */
  function update(patch: Partial<Settings>, persist = true) {
    const next = { ...settings(), ...patch };
    setSettings(next);
    if (persist) store.set(next);
  }
  const setLayout = (l: LayoutState, persist = true) => update({ layout: l }, persist);

  const actions = {
    setLook: (v: Look) => update({ look: v }),
    setAccent: (v: Accent) => update({ accent: v }),
    setSidebarView: (v: SidebarView) => update({ sidebarView: v }),
    setBottomTab: (v: BottomTab) => update({ bottomTab: v }),
    toggle: (p: Panel) => setLayout(toggle(layout(), p)),
    show: (p: Panel, open: boolean) => setLayout(setOpen(layout(), p, open)),
    resizeColumn: (p: "sidebar" | "chat", v: number, persist: boolean) => setLayout(resizeColumn(layout(), p, v, avail()), persist),
    resizeBottom: (v: number, persist: boolean) => setLayout(resizeBottom(layout(), v, benchH()), persist),
    commitLayout: () => store.set(settings()),
    resetPanel: (p: Panel) => {
      setLayout(resetPanelSize(layout(), p));
      toast(p === "chat" ? "Chat width reset" : p === "sidebar" ? "Sidebar width reset" : "Panel height reset");
    },
    resetSizes: () => {
      setLayout(resetSizes(layout()));
      toast("Panel sizes reset");
    },
    openPalette: () => setPaletteOpen(true),
    closePalette: () => setPaletteOpen(false),
    openSettings: () => {
      setPaletteOpen(false);
      setSettingsOpen(true);
    },
    closeSettings: () => setSettingsOpen(false),
  };

  // Commands and keybindings.
  const commands = new CommandRegistry();
  const keys = new KeybindingRegistry();
  DEFAULT_BINDINGS.forEach(([c, id]) => keys.bind(c, id));
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  commands.register(
    { id: "palette.open", title: "Search commands", run: actions.openPalette },
    { id: "view.toggleSidebar", title: "Toggle left sidebar", keywords: "sessions explorer changes panel hide show", run: () => actions.toggle("sidebar") },
    { id: "view.toggleBottom", title: "Toggle bottom panel", keywords: "terminal agents status hide show", run: () => actions.toggle("bottom") },
    { id: "view.toggleChat", title: "Toggle chat", keywords: "right panel hide show", run: () => actions.toggle("chat") },
    { id: "view.resetSizes", title: "Reset panel sizes", keywords: "layout width height default", run: actions.resetSizes },
    { id: "settings.open", title: "Open settings", keywords: "preferences", run: actions.openSettings },
    ...LOOKS.map((l) => ({
      id: `look.${l}`,
      title: `Look: ${l}`,
      keywords: `theme appearance ${l === "paper" ? "light" : l === "system" ? "os auto" : "dark"}`,
      checked: () => settings().look === l,
      run: () => {
        actions.setLook(l);
        toast(`Look: ${l}`);
      },
    })),
    ...ACCENTS.map((a) => ({
      id: `accent.${a}`,
      title: `Accent: ${a}`,
      keywords: "color colour",
      checked: () => settings().accent === a,
      run: () => {
        actions.setAccent(a);
        toast(`Accent: ${a}`);
      },
    })),
    ...(["sessions", "explorer", "changes"] as const).map((v) => ({
      id: `sidebar.${v}`,
      title: `Show ${cap(v)}`,
      keywords: "sidebar view",
      run: () => {
        actions.setSidebarView(v);
        actions.show("sidebar", true);
      },
    })),
    ...(["terminal", "agents", "status"] as const).map((t) => ({
      id: `bottom.${t}`,
      title: `Show ${cap(t)}`,
      keywords: "bottom panel tab",
      run: () => {
        actions.setBottomTab(t);
        actions.show("bottom", true);
      },
    })),
  );

  return {
    settings,
    saveState,
    look,
    layout,
    columns,
    bottom,
    avail,
    setAvail,
    benchH,
    setBenchH,
    osLight,
    setOsLight,
    maximized,
    setMaximized,
    paletteOpen,
    settingsOpen,
    actions,
    commands,
    keys,
    store,
  };
}
