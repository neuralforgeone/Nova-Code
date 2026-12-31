// What a link in agent text does in the main window.

import type { LinkHost } from "../../lib/chatlinks";
import { errText } from "../../lib/errtext";
import { imageApi } from "../../lib/images";
import { absOf, pathApi, pathError } from "../../lib/pathmenu";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";

export function linkHost(app: AppState, root: () => string | null, files: () => readonly string[]): LinkHost {
  const reveal = (path: string) => void pathApi.reveal(path).catch((e) => toast(pathError(e)));
  return {
    root,
    files,
    edit: (path, line) =>
      void app.ws.openFile(path).then(
        () => {
          // The expanded chat covers the editor.
          if (app.chatFocus()) app.setChatFocus(false);
          void app.ws.openAt(path, line);
        },
        // Files the editor cannot show open in their folder.
        (e) => (/binary file|UTF-8|too large/.test(String(e?.message ?? e)) ? reveal(absOf(root()!, path)) : toast(errText(e))),
      ),
    reveal,
    // Pictures that cannot load open in their folder.
    picture: (path) => void imageApi.show(path).then(app.browser.setLightbox, () => reveal(path)),
    large: (src) => app.browser.setLightbox(src),
    page: (url, inside) => void (inside ? app.browser.go(url) : app.browser.openExternal(url)).catch((e) => toast(errText(e))),
  };
}
