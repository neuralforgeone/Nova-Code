// What a link in agent text does in the main window.

import { onLinkClick, onLinkMenu, onNameOver, type LinkHost } from "../../lib/chatlinks";
import { onCopyClick } from "../../lib/copycode";
import { errText } from "../../lib/errtext";
import { imageApi } from "../../lib/images";
import { absOf, pathApi, pathError, relOf } from "../../lib/pathmenu";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";

/** Events for links and copy buttons in agent text. */
export const textEvents = (h: LinkHost) => ({
  onClick: (e: MouseEvent) => void (onCopyClick(e) || onLinkClick(e, h)),
  onKeyDown: (e: KeyboardEvent) => void (e.key === "Enter" && (e.target as HTMLElement).matches("[role=link]") && onLinkClick(e, h)),
  onMouseOver: (e: MouseEvent) => onNameOver(e, h),
  onContextMenu: (e: MouseEvent) => void onLinkMenu(e, h),
});

/** For the terminal and the dev server log. */
export const sessionLinks = (app: AppState): LinkHost => linkHost(app, () => app.chat()?.root() ?? app.ws.project()?.root ?? null, () => app.chat()?.files() ?? []);

export function linkHost(app: AppState, root: () => string | null, files: () => readonly string[]): LinkHost {
  const reveal = (path: string) => void pathApi.reveal(path, root()).catch((e) => toast(pathError(e)));
  return {
    root,
    files,
    edit: (path, line) => {
      const abs = absOf(root()!, path);
      // The editor only has files of the open session's folder.
      const rel = relOf(app.ws.project()?.root ?? null, abs);
      if (rel === null) return reveal(abs);
      void app.ws.openFile(rel).then(
        () => {
          // The expanded chat covers the editor.
          if (app.chatFocus()) app.setChatFocus(false);
          void app.ws.openAt(rel, line);
        },
        // Files the editor cannot show open in their folder.
        (e) => (/binary file|UTF-8|too large/.test(String(e?.message ?? e)) ? reveal(abs) : toast(errText(e))),
      );
    },
    reveal,
    // Pictures that cannot load open in their folder.
    picture: (path) => void imageApi.show(path).then(app.browser.setLightbox, () => reveal(path)),
    large: (src) => app.browser.setLightbox(src),
    page: (url, inside) => void (inside ? app.browser.go(url) : app.browser.openExternal(url)).catch((e) => toast(errText(e))),
  };
}
