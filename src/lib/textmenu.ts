// The app's own right-click menu for text: inputs, text areas, the editor and terminals.
// The WebView2 menu is off in the app windows (src-tauri/src/chrome.rs), and right-clicks
// elsewhere show nothing unless a component has its own menu (session rows, Explorer).

import { createSignal } from "solid-js";
import { isMac } from "./os";

export type TextAction = "cut" | "copy" | "paste" | "selectAll";

export interface TextMenuState {
  x: number;
  y: number;
  /** What the menu acts on. */
  kind: "field" | "editor" | "terminal";
  el: HTMLElement;
  canCut: boolean;
  canCopy: boolean;
}

const [state, setState] = createSignal<TextMenuState | null>(null);
export const textMenu = state;
export const closeTextMenu = () => setState(null);

const editable = (el: HTMLElement) =>
  (el instanceof HTMLTextAreaElement && !el.readOnly && !el.disabled) ||
  (el instanceof HTMLInputElement && !el.readOnly && !el.disabled && /^(text|search|url|email|password|number|tel|)$/.test(el.type));

/** Which text surface a right-click landed on, if any. */
export function targetOf(t: EventTarget | null): Pick<TextMenuState, "kind" | "el"> | null {
  const el = t instanceof HTMLElement ? t : null;
  if (!el) return null;
  const term = el.closest<HTMLElement>(".xterm")?.parentElement;
  if (term) return { kind: "terminal", el: term };
  const cm = el.closest<HTMLElement>(".cm-content, .cm-editor");
  if (cm) return { kind: "editor", el: (cm.querySelector(".cm-content") as HTMLElement) ?? cm };
  if (editable(el)) return { kind: "field", el };
  return null;
}

function hasSelection(t: Pick<TextMenuState, "kind" | "el">): boolean {
  if (t.kind === "terminal") {
    const d = { v: false };
    t.el.dispatchEvent(new CustomEvent("nova-hassel", { detail: d }));
    return d.v;
  }
  if (t.kind === "field") {
    const f = t.el as HTMLInputElement | HTMLTextAreaElement;
    return (f.selectionEnd ?? 0) > (f.selectionStart ?? 0) && !(f instanceof HTMLInputElement && f.type === "password");
  }
  return !!document.getSelection()?.toString();
}

/** Installs the handler on a document; returns a function that removes it. */
export function installTextMenu(doc: Document = document): () => void {
  const onMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    // The page in the Browser tab is a separate webview; nothing to do for it here.
    e.preventDefault();
    const t = targetOf(e.target);
    if (!t) return closeTextMenu();
    const sel = hasSelection(t);
    setState({ x: e.clientX, y: e.clientY, ...t, canCut: sel && t.kind !== "terminal", canCopy: sel });
  };
  doc.addEventListener("contextmenu", onMenu);
  return () => doc.removeEventListener("contextmenu", onMenu);
}

/**
 * macOS pastes into `el` itself: when the page reads the clipboard, WebKit first shows a "Paste"
 * bubble of its own (src-tauri/src/chrome.rs). False where the page has to paste.
 */
async function pasteNative(el: HTMLElement | null): Promise<boolean> {
  if (!isMac() || !el) return false;
  const { invoke, isTauri } = await import("@tauri-apps/api/core");
  if (!isTauri()) return false;
  el.focus();
  return invoke<boolean>("paste_native").catch(() => false);
}

/** Runs a menu action on what the menu was opened for. */
export async function runTextAction(m: TextMenuState, a: TextAction): Promise<void> {
  closeTextMenu();
  if (a === "paste" && (await pasteNative(m.kind === "terminal" ? m.el.querySelector(".xterm-helper-textarea") : m.el))) return;
  if (m.kind === "terminal") {
    // The terminal's host element (lib/terminals.ts) listens for these itself.
    const xt = m.el;
    if (a === "copy") xt.dispatchEvent(new CustomEvent("nova-copy"));
    else if (a === "selectAll") xt.dispatchEvent(new CustomEvent("nova-selectall"));
    else if (a === "paste") {
      const text = await navigator.clipboard.readText().catch(() => "");
      if (text) xt.dispatchEvent(new CustomEvent("nova-paste", { detail: text }));
    }
    return;
  }
  m.el.focus();
  if (a === "selectAll") {
    if (m.el instanceof HTMLInputElement || m.el instanceof HTMLTextAreaElement) m.el.select();
    else document.execCommand("selectAll");
    return;
  }
  if (a === "copy" || a === "cut") {
    document.execCommand(a);
    return;
  }
  const text = await navigator.clipboard.readText().catch(() => "");
  // insertText goes through the normal input events, so Solid bindings and CodeMirror see it.
  if (text) document.execCommand("insertText", false, text);
}
