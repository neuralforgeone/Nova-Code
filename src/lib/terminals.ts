// Terminal tabs: xterm.js instances wired to Rust PTYs (src-tauri/src/pty.rs).
// Terminals live outside the component tree, so switching bottom-panel tabs
// or hiding the panel never kills a shell or loses scrollback.

import { createSignal } from "solid-js";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import type { LinkHost } from "./chatlinks";
import { t } from "./i18n";
import { terminalKey } from "./keybindings";
import { inTauri, isMac } from "./platform";
import { terminalFontFamily } from "./termfont";
import { addLinks } from "./termlinks";
import type { ResolvedLook } from "./theme";

export interface ShellInfo {
  id: string;
  name: string;
  path: string;
  args: string[];
}

export interface TermTab {
  key: number;
  title: string;
  exited: boolean;
  /** The session the terminal belongs to; only that session shows it. */
  group: string;
}

/** Where a group's terminals start: the session folder and its environment. */
export interface TermContext {
  cwd?: string;
  vars?: Record<string, string>;
  envId?: string;
  secrets?: string[];
}

interface Instance {
  tab: TermTab;
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  ptyId: number | null;
  /** The shell it was started with (null: the default), for starting it again. */
  shell: string | null;
  /** A shell is being started for it: a second one never starts. */
  spawning?: boolean;
  /** Its last start failed: it does not start again by itself, only with Enter. */
  failed?: boolean;
  /** Closed: a shell that starts after this is killed at once. */
  disposed?: boolean;
}

/** ANSI colors per look; the UI colors come from tokens.css. */
const ANSI: Record<"dark" | "paper", Partial<ITheme>> = {
  dark: {
    black: "#232328", red: "#ef8f83", green: "#8ccb9b", yellow: "#f2b45c", blue: "#8fb8ff", magenta: "#d6a6e6", cyan: "#7fd6c8", white: "#b8b6ae",
    brightBlack: "#5d5b55", brightRed: "#f5aaa0", brightGreen: "#a8dcb4", brightYellow: "#f6c987", brightBlue: "#afcbff", brightMagenta: "#e4c0f0", brightCyan: "#a3e4da", brightWhite: "#edece7",
  },
  paper: {
    black: "#1c1914", red: "#ab3b2a", green: "#2b7742", yellow: "#8a5508", blue: "#2f5fb3", magenta: "#8b3fa0", cyan: "#1d7470", white: "#625c51",
    brightBlack: "#7c7568", brightRed: "#a63b2b", brightGreen: "#348a4e", brightYellow: "#985208", brightBlue: "#3b6fc7", brightMagenta: "#9c4db2", brightCyan: "#1d716d", brightWhite: "#1c1914",
  },
};

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Smaller letters in compact density. */
const fontSize = () => 12 * (Number(cssVar("--scale")) || 1);

function withAlpha(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** xterm needs concrete colors; read them from the live CSS variables. */
export function terminalTheme(look: ResolvedLook): ITheme {
  const acc = cssVar("--acc") || "#f2b45c";
  return {
    background: cssVar("--s1") || "#131316",
    foreground: cssVar("--mid") || "#b8b6ae",
    cursor: acc,
    cursorAccent: cssVar("--s1") || "#131316",
    selectionBackground: withAlpha(acc, look === "paper" ? 0.25 : 0.3),
    scrollbarSliderBackground: withAlpha(look === "paper" ? "#000000" : "#ffffff", 0.12),
    scrollbarSliderHoverBackground: withAlpha(look === "paper" ? "#000000" : "#ffffff", 0.2),
    ...ANSI[look === "paper" ? "paper" : "dark"],
  };
}

export interface TerminalOptions {
  scrollback: () => number;
  fontFamily: () => string;
  shell: () => string | null;
  look: () => ResolvedLook;
  onError: (msg: string) => void;
}

export type Terminals = ReturnType<typeof createTerminals>;

export function createTerminals(opts: TerminalOptions) {
  const [allTabs, setTabs] = createSignal<TermTab[]>([]);
  const [group, setGroupSig] = createSignal("default");
  const [activeBy, setActiveBy] = createSignal<Record<string, number | null>>({});
  const contexts = new Map<string, TermContext>();
  const tabs = () => allTabs().filter((t) => t.group === group());
  const active = () => activeBy()[group()] ?? null;
  const setActive = (k: number | null, g = group()) => setActiveBy((a) => ({ ...a, [g]: k }));
  const [shells, setShells] = createSignal<ShellInfo[]>([]);
  const instances = new Map<number, Instance>();
  let host: HTMLElement | null = null;
  let nextKey = 0;
  let resizeObs: ResizeObserver | undefined;
  let fitQueued = false;

  // A reloaded page (dev) has no handle on shells started before it: end them.
  const cleaned = inTauri() ? import("@tauri-apps/api/core").then((c) => c.invoke("pty_kill_all")).catch(() => {}) : Promise.resolve();

  const update = (key: number, patch: Partial<TermTab>) => setTabs((ts) => ts.map((t) => (t.key === key ? { ...t, ...patch } : t)));

  async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const core = await import("@tauri-apps/api/core");
    return core.invoke<T>(cmd, args);
  }

  async function loadShells(): Promise<ShellInfo[]> {
    if (!inTauri()) return [];
    if (!shells().length) setShells(await invoke<ShellInfo[]>("list_shells").catch(() => []));
    return shells();
  }

  /** Fits the visible terminal to its box; skipped while the box has no real size. */
  function fitActive() {
    const inst = active() !== null ? instances.get(active()!) : undefined;
    if (!inst || !host || host.clientWidth < 60 || host.clientHeight < 30) return;
    try {
      inst.fit.fit();
    } catch {
      /* not rendered yet */
    }
  }

  function queueFit() {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      fitActive();
    });
  }

  async function spawn(inst: Instance, shellId: string | null) {
    if (inst.spawning) return;
    inst.spawning = true;
    try {
      await start(inst, shellId);
    } finally {
      inst.spawning = false;
    }
  }

  async function start(inst: Instance, shellId: string | null) {
    await cleaned;
    const { Channel } = await import("@tauri-apps/api/core");
    const onData = new Channel<ArrayBuffer | number[]>();
    onData.onmessage = (buf) => inst.term.write(buf instanceof ArrayBuffer ? new Uint8Array(buf) : Uint8Array.from(buf));
    const onExit = new Channel<number>();
    onExit.onmessage = (code) => {
      inst.ptyId = null;
      update(inst.tab.key, { exited: true });
      inst.term.write(`\r\n\x1b[2m${t("[process exited with code {code}] press enter to start a new shell", { code: String(code) })}\x1b[0m\r\n`);
    };
    try {
      const ctx = contexts.get(inst.tab.group) ?? {};
      const r = await invoke<{ id: number; shell: ShellInfo }>("pty_spawn", {
        shell: shellId,
        cols: inst.term.cols,
        rows: inst.term.rows,
        cwd: ctx.cwd ?? null,
        vars: ctx.vars ?? null,
        envId: ctx.envId ?? null,
        secrets: ctx.secrets ?? null,
        onData,
        onExit,
      });
      if (inst.disposed) return void invoke("pty_kill", { id: r.id }).catch(() => {});
      inst.ptyId = r.id;
      inst.failed = false;
      // Short tab titles, like the mockup's terse labels: "pwsh", "cmd", "bash".
      update(inst.tab.key, { title: r.shell.id === "gitbash" ? "bash" : r.shell.id, exited: false });
    } catch (e) {
      inst.failed = true;
      update(inst.tab.key, { exited: true });
      inst.term.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
      opts.onError(String(e));
    }
  }

  function create(shellId: string | null = opts.shell()): number | null {
    if (!host || !inTauri()) return null;
    const key = ++nextKey;
    const term = new Terminal({
      // The user's font, Geist Mono, then installed Nerd/Powerline fonts for prompt glyphs.
      fontFamily: terminalFontFamily(opts.fontFamily()),
      fontSize: fontSize(),
      lineHeight: 1.3,
      cursorBlink: false,
      cursorStyle: "bar",
      cursorWidth: 2,
      scrollback: opts.scrollback(),
      theme: terminalTheme(opts.look()),
      allowProposedApi: false,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const el = document.createElement("div");
    el.className = "xt";
    host.appendChild(el);
    const tab: TermTab = { key, title: "terminal", exited: false, group: group() };
    const inst: Instance = { tab, term, fit, el, ptyId: null, shell: shellId };
    instances.set(key, inst);
    setTabs((ts) => [...ts, tab]);
    select(key);
    term.open(el);
    fitActive();
    addLinks(term, () => links);
    // The app's right-click menu (lib/textmenu.ts) reaches the terminal through these events:
    // xterm draws its own selection, so the page's selection does not hold it.
    el.addEventListener("nova-copy", () => void (term.hasSelection() && navigator.clipboard.writeText(term.getSelection())));
    el.addEventListener("nova-paste", (e) => term.paste((e as CustomEvent<string>).detail));
    el.addEventListener("nova-selectall", () => term.selectAll());
    el.addEventListener("nova-hassel", (e) => void ((e as CustomEvent<{ v: boolean }>).detail.v = term.hasSelection()));

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const act = terminalKey(e, isMac(), term.hasSelection());
      if (act === "copy") {
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        e.preventDefault();
        return false;
      }
      // ctrl v / ctrl shift v: let the browser paste into xterm's textarea (xterm handles the paste event).
      return act !== "paste";
    });
    term.onData((data) => {
      if (inst.ptyId === null) {
        if (inst.tab && allTabs().find((t) => t.key === key)?.exited && data === "\r") {
          term.write("\r\n");
          void spawn(inst, shellId);
        }
        return;
      }
      void invoke("pty_write", { id: inst.ptyId, data }).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      if (inst.ptyId !== null) void invoke("pty_resize", { id: inst.ptyId, cols, rows }).catch(() => {});
    });
    void spawn(inst, shellId);
    return key;
  }

  function select(key: number) {
    const inst0 = instances.get(key);
    if (inst0 && inst0.tab.group !== group()) return;
    setActive(key);
    for (const [k, i] of instances) i.el.hidden = k !== key;
    queueFit();
    requestAnimationFrame(() => instances.get(key)?.term.focus());
    if (inst0) shown(inst0);
  }

  /**
   * A terminal coming back on screen (a session switch, a tab click) is drawn again, and one
   * whose shell ended starts a fresh shell by itself: a dead terminal is never left showing.
   */
  function shown(inst: Instance) {
    requestAnimationFrame(() => !inst.disposed && inst.term.refresh(0, inst.term.rows - 1));
    if (inst.ptyId !== null || inst.spawning || inst.failed || !allTabs().find((t) => t.key === inst.tab.key)?.exited) return;
    // The old output and its exit line stay above the new prompt.
    inst.term.write("\r\n");
    void spawn(inst, inst.shell);
  }

  function close(key: number) {
    const inst = instances.get(key);
    if (!inst) return;
    if (inst.ptyId !== null) void invoke("pty_kill", { id: inst.ptyId }).catch(() => {});
    inst.disposed = true;
    inst.term.dispose();
    inst.el.remove();
    instances.delete(key);
    const g = inst.tab.group;
    const list = allTabs().filter((t) => t.group === g);
    const i = list.findIndex((t) => t.key === key);
    const rest = list.filter((t) => t.key !== key);
    setTabs((ts) => ts.filter((t) => t.key !== key));
    if (activeBy()[g] === key) {
      const next = rest[i] ?? rest[i - 1];
      if (next && g === group()) select(next.key);
      else setActive(next ? next.key : null, g);
    }
  }

  /** Shows one session's terminals; new ones start in its folder with its environment. */
  function setGroup(g: string, ctx: TermContext) {
    contexts.set(g, ctx);
    if (g === group()) return;
    setGroupSig(g);
    const k = activeBy()[g] ?? null;
    for (const [key, i] of instances) i.el.hidden = key !== k;
    if (k !== null) queueFit();
    showActive();
  }

  /** Ends every terminal of a session (the session was deleted). */
  function dropGroup(g: string) {
    for (const t of allTabs().filter((x) => x.group === g)) close(t.key);
    contexts.delete(g);
  }

  /** The terminal on screen, shown again (the panel opened, the Terminal tab picked). */
  function showActive() {
    const k = active();
    const inst = k !== null ? instances.get(k) : undefined;
    if (inst) shown(inst);
  }

  let links: LinkHost | null = null;
  /** Connects the panel's terminal area. `to` handles links. */
  function attach(el: HTMLElement | null, to: LinkHost | null = null) {
    resizeObs?.disconnect();
    host = el;
    links = to;
    if (!el) return;
    for (const i of instances.values()) el.appendChild(i.el);
    resizeObs = new ResizeObserver(queueFit);
    resizeObs.observe(el);
  }

  /** Re-colors every terminal after a look or accent change. */
  function retheme() {
    const theme = terminalTheme(opts.look());
    for (const i of instances.values()) i.term.options.theme = theme;
  }

  /** New density: set the font size and fit again. */
  function rescale() {
    for (const i of instances.values()) i.term.options.fontSize = fontSize();
    queueFit();
  }

  function setScrollback(n: number) {
    for (const i of instances.values()) i.term.options.scrollback = n;
  }

  /** Applies a font change to every open terminal and refits (cell size changes). */
  function setFont(user: string) {
    const family = terminalFontFamily(user);
    for (const i of instances.values()) i.term.options.fontFamily = family;
    queueFit();
  }

  return {
    setFont,
    tabs,
    group,
    setGroup,
    dropGroup,
    active,
    shells,
    loadShells,
    create,
    select,
    close,
    attach,
    retheme,
    rescale,
    setScrollback,
    fit: queueFit,
    focus: () => (active() !== null ? instances.get(active()!)?.term.focus() : undefined),
    showActive,
    /** Makes sure at least one terminal exists (first time the panel shows). */
    ensure: () => {
      if (!tabs().length) create();
    },
    disposeAll: () => [...instances.keys()].forEach(close),
  };
}
