// Slash commands that act on the app rather than the chat: open a settings
// page, a tab or the browser, rename or export the session, write a bug
// report. chat.ts runs the chat's own commands and hands the rest here.

import { addressOf } from "./browsercfg";
import { bugMarkdown, type BugFacts } from "./exportmd";
import { t } from "./i18n";
import { initInstructions } from "./instructions";

export interface SlashAppDeps {
  openSettings(section: string): void;
  /** Shows a bottom panel tab (Status). */
  showBottom(tab: "status"): void;
  /** Shows the session list in the sidebar. */
  showSessions(): void;
  rename(sid: string, name: string): void;
  /** Starts renaming the session's row in the list. */
  askRename(sid: string): void;
  exportMarkdown(sid: string): Promise<unknown>;
  /** The Browser tab, at a page when given. */
  browse(url: string | null): Promise<void> | void;
  /** What /bug writes down about this session and the app. */
  bugFacts(sid: string): BugFacts;
  /** Saves Markdown where the user picks (starting in `folder`); the path, or null when cancelled. */
  saveMarkdown(name: string, text: string, folder?: string): Promise<string | null>;
  /** The session's folder: the save dialog starts there, so the report opens in the editor. */
  folderOf?(sid: string): string | null;
  /** Opens a saved file in the editor when it is inside the open folder; false otherwise. */
  openFile(path: string): Promise<boolean>;
  init?: () => Promise<void>;
  toast(s: string): void;
}

/** Runs an app-level command; false when `name` is not one. */
export async function appSlash(d: SlashAppDeps, name: string, arg: string, sid: string): Promise<boolean> {
  switch (name) {
    case "/init":
      await (d.init ?? initInstructions)();
      return true;
    case "/export":
      await d.exportMarkdown(sid);
      return true;
    case "/usage":
      d.openSettings("usage");
      return true;
    case "/status":
      d.showBottom("status");
      return true;
    case "/memory":
      d.openSettings("memory");
      return true;
    case "/skills":
      d.openSettings("skills");
      return true;
    case "/mcp":
      d.openSettings("mcp");
      return true;
    case "/permissions":
      d.openSettings("agent");
      return true;
    case "/rename":
      if (arg.trim()) {
        d.rename(sid, arg);
        d.toast(t("Renamed"));
      } else {
        d.showSessions();
        d.askRename(sid);
      }
      return true;
    case "/browse": {
      if (!arg.trim()) {
        await d.browse(null);
        return true;
      }
      const url = addressOf(arg);
      if (!url) d.toast(t("Type an address, like {example}", { example: "localhost:4317/login" }));
      else await d.browse(url);
      return true;
    }
    case "/bug": {
      const text = bugMarkdown(d.bugFacts(sid));
      try {
        const path = await d.saveMarkdown("novacode-bug-report.md", text, d.folderOf?.(sid) ?? undefined);
        if (!path) return true;
        if (!(await d.openFile(path))) d.toast(t("Saved the bug report to {path}. Nothing was sent", { path }));
        else d.toast(t("Bug report opened in the editor. Nothing was sent"));
      } catch (e) {
        d.toast(t("Could not save the file: {err}", { err: e instanceof Error ? e.message : String(e) }));
      }
      return true;
    }
    default:
      return false;
  }
}
